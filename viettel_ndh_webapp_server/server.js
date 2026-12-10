const express = require('express');
const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = 'https://nguoidonghanh.viettel.vn';
const DATA_FILE = path.join(__dirname, 'data', 'store.json');

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function loadStore() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch (e) {}
  return { users: {} };
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function getOrCreateUser(store, username) {
  const key = (username || 'taitc4').trim().toLowerCase();
  if (!store.users[key]) {
    store.users[key] = {
      username: key,
      fullName: 'Nhân viên Viettel',
      province: 'Lâm Đồng',
      unit: 'Chi nhánh Công trình Viettel',
      dept: 'Trung tâm Kỹ thuật',
      role: 'Nhân viên Kỹ thuật dây máy',
      email: `${key}@viettel.com.vn`,
      cookie: '',
      readCount: 0,
      runsCount: 0,
      unreadCount: 0,
      dailyEnabled: false,
      scheduleTime: '03:00',
      lastAutoRunDate: '',
      lastSyncAt: null,
      summaries: [],
      quizArticles: []
    };
  }
  return store.users[key];
}

function buildHeaders(cookie) {
  return {
    'Cookie': cookie,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
    'Referer': `${BASE_URL}/tin-chua-doc`
  };
}

function parseUnreadArticles(html) {
  const $ = cheerio.load(html);
  const pageTitle = $('title').text().trim();
  const isLoginPage = html.includes('dang-nhap') && $('.mdl-category .item').length === 0 && /đăng nhập/i.test(pageTitle);

  const seen = new Set();
  const articles = [];

  $('.mdl-category .item').each((_, el) => {
    const card = $(el);
    const linkEl = card.find('h3 > a[href]').first().length
      ? card.find('h3 > a[href]').first()
      : card.find('a[href^="/tin-chua-doc/"]').first();

    const rawHref = (linkEl.attr('href') || '').trim();
    if (!rawHref || rawHref.includes('#box-')) return;

    let fullUrl = '';
    try {
      fullUrl = new URL(rawHref, BASE_URL).href.split('#')[0];
    } catch (e) {
      return;
    }

    const pathname = new URL(fullUrl).pathname.replace(/\/+$/, '');
    if (!pathname || pathname === '/tin-chua-doc' || seen.has(fullUrl)) return;
    seen.add(fullUrl);

    const title = (linkEl.attr('title') || linkEl.text() || '').replace(/\s+/g, ' ').trim();
    const time = card.find('p.time').text().replace(/\s+/g, ' ').trim();
    const snippet = card.find('p.content').text().replace(/\s+/g, ' ').trim();

    articles.push({ url: fullUrl, title: title || fullUrl, time, snippet });
  });

  return { isLoginPage, articles };
}

function analyzeArticleHtml(html, fallbackTitle, fallbackSnippet) {
  const $ = cheerio.load(html);
  $('header, nav, footer, aside, script, style').remove();

  const radioCount = $('input[type="radio"]').length;
  const hasQuizEl = $('[class*="quiz"], [id*="quiz"], [class*="question"], [id*="question"], [class*="cau-hoi"], [class*="survey"]').length > 0;
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const lower = bodyText.toLowerCase();
  const hasQuizKeyword = ['trả lời câu hỏi', 'gửi câu trả lời', 'nộp bài', 'chọn đáp án', 'câu hỏi kiểm tra'].some((kw) => lower.includes(kw));

  const hasQuiz = radioCount >= 2 || hasQuizEl || hasQuizKeyword;

  // Trích xuất 2-3 câu ý chính từ nội dung bài viết
  const paragraphs = [];
  $('article p, .detail-content p, .content-detail p, .mdl-detail p, main p').each((_, p) => {
    const t = $(p).text().replace(/\s+/g, ' ').trim();
    if (t.length >= 40 && !t.startsWith('Thứ ')) paragraphs.push(t);
  });

  const summary = paragraphs.slice(0, 2).join(' ') || fallbackSnippet || `Đã đọc bài: ${fallbackTitle}`;
  return { hasQuiz, summary: summary.slice(0, 320) };
}

async function fetchUnreadForUser(user) {
  if (!user.cookie) {
    throw new Error('Chưa cấu hình Cookie đăng nhập.');
  }
  const res = await fetch(`${BASE_URL}/tin-chua-doc`, {
    method: 'GET',
    headers: buildHeaders(user.cookie),
    redirect: 'follow'
  });
  if (!res.ok) {
    throw new Error(`Không truy cập được trang (HTTP ${res.status}).`);
  }
  const html = await res.text();
  const { isLoginPage, articles } = parseUnreadArticles(html);
  if (isLoginPage || res.url.includes('dang-nhap')) {
    throw new Error('Cookie đã hết hạn hoặc chưa đăng nhập. Vui lòng cập nhật lại Cookie.');
  }
  user.unreadCount = articles.length;
  user.lastSyncAt = new Date().toISOString();
  return articles;
}

async function runAutoReadForUser(user) {
  const articles = await fetchUnreadForUser(user);
  if (articles.length === 0) {
    return { total: 0, readNow: 0, quizArticles: [], summaries: [] };
  }

  let readNow = 0;
  const newSummaries = [];
  const quizArticles = [];

  for (const item of articles) {
    try {
      const res = await fetch(item.url, {
        method: 'GET',
        headers: buildHeaders(user.cookie),
        redirect: 'follow'
      });
      if (!res.ok) continue;
      const html = await res.text();
      const { hasQuiz, summary } = analyzeArticleHtml(html, item.title, item.snippet);

      readNow += 1;
      newSummaries.unshift({
        title: item.title,
        url: item.url,
        time: item.time,
        summary,
        hasQuiz,
        readAt: new Date().toISOString()
      });

      if (hasQuiz) {
        quizArticles.push({ title: item.title, url: item.url, time: item.time });
      }
    } catch (e) {}

    await new Promise((r) => setTimeout(r, 350));
  }

  user.readCount += readNow;
  user.runsCount += 1;
  user.quizArticles = quizArticles;
  user.summaries = [...newSummaries, ...(user.summaries || [])].slice(0, 40);

  // Kiểm tra lại số tin chưa đọc thực tế sau khi đọc
  try {
    const remaining = await fetchUnreadForUser(user);
    user.unreadCount = remaining.length;
  } catch (e) {
    user.unreadCount = quizArticles.length;
  }

  return {
    total: articles.length,
    readNow,
    quizArticles,
    summaries: newSummaries
  };
}

function sanitizeUser(u) {
  const { cookie, ...rest } = u;
  return { ...rest, hasCookie: Boolean(cookie && cookie.length > 10) };
}

// API Endpoints
app.get('/api/user/:username', (req, res) => {
  const store = loadStore();
  const user = getOrCreateUser(store, req.params.username);
  saveStore(store);
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.post('/api/user/:username/profile', (req, res) => {
  const store = loadStore();
  const user = getOrCreateUser(store, req.params.username);
  const fields = ['fullName', 'province', 'unit', 'dept', 'role', 'email'];
  for (const f of fields) {
    if (typeof req.body[f] === 'string' && req.body[f].trim()) {
      user[f] = req.body[f].trim();
    }
  }
  saveStore(store);
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.post('/api/user/:username/cookie', async (req, res) => {
  const store = loadStore();
  const user = getOrCreateUser(store, req.params.username);
  const cookie = String(req.body.cookie || '').trim();
  if (!cookie) {
    return res.status(400).json({ ok: false, error: 'Vui lòng dán chuỗi Cookie hợp lệ.' });
  }
  user.cookie = cookie;
  try {
    const articles = await fetchUnreadForUser(user);
    saveStore(store);
    res.json({ ok: true, user: sanitizeUser(user), articles });
  } catch (err) {
    saveStore(store);
    res.status(400).json({ ok: false, error: err.message, user: sanitizeUser(user) });
  }
});

app.post('/api/user/:username/sync', async (req, res) => {
  const store = loadStore();
  const user = getOrCreateUser(store, req.params.username);
  try {
    const articles = await fetchUnreadForUser(user);
    saveStore(store);
    res.json({ ok: true, user: sanitizeUser(user), articles });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/user/:username/auto-read', async (req, res) => {
  const store = loadStore();
  const user = getOrCreateUser(store, req.params.username);
  try {
    const result = await runAutoReadForUser(user);
    saveStore(store);
    res.json({ ok: true, result, user: sanitizeUser(user) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/user/:username/schedule', (req, res) => {
  const store = loadStore();
  const user = getOrCreateUser(store, req.params.username);
  user.dailyEnabled = Boolean(req.body.dailyEnabled);
  if (typeof req.body.scheduleTime === 'string' && /^\d{2}:\d{2}$/.test(req.body.scheduleTime)) {
    user.scheduleTime = req.body.scheduleTime;
  }
  saveStore(store);
  res.json({ ok: true, user: sanitizeUser(user) });
});

// Bộ lập lịch chạy ngầm mỗi phút (mặc định 03:00 sáng)
setInterval(async () => {
  const now = new Date();
  const hhmm = now.toTimeString().slice(0, 5);
  const today = now.toISOString().slice(0, 10);

  const store = loadStore();
  let changed = false;

  for (const key of Object.keys(store.users)) {
    const u = store.users[key];
    if (u.dailyEnabled && u.cookie && u.scheduleTime === hhmm && u.lastAutoRunDate !== today) {
      u.lastAutoRunDate = today;
      changed = true;
      try {
        await runAutoReadForUser(u);
        console.log(`[Scheduler ${hhmm}] Đã tự động đọc cho ${u.username}`);
      } catch (err) {
        console.error(`[Scheduler ${hhmm}] Lỗi với ${u.username}:`, err.message);
      }
    }
  }

  if (changed) saveStore(store);
}, 60 * 1000);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Viettel NDH Auto Reader đang chạy tại http://localhost:${PORT}`);
});
