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
      fullName: key,
      province: 'Viettel',
      unit: 'Chưa cập nhật',
      dept: 'Chưa cập nhật',
      role: 'Chưa cập nhật',
      email: `${key}@viettel.com.vn`,
      cookie: '',
      passwordSaved: '',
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

// Quản lý Cookie Jar thủ công qua các bước redirect
function mergeCookies(jar, setCookieHeaders) {
  if (!Array.isArray(setCookieHeaders)) return;
  for (const raw of setCookieHeaders) {
    const firstPart = String(raw).split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      jar[name] = val;
    }
  }
}

function jarToString(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function stringToJar(cookieStr) {
  const jar = {};
  if (!cookieStr) return jar;
  for (const part of cookieStr.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0) {
      jar[part.slice(0, eqIdx).trim()] = part.slice(eqIdx + 1).trim();
    }
  }
  return jar;
}

function buildHeaders(cookieStr, referer = `${BASE_URL}/tin-chua-doc`) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
    'Referer': referer
  };
  if (cookieStr) headers['Cookie'] = cookieStr;
  return headers;
}

async function fetchWithCookies(url, options = {}, jar = {}, maxRedirects = 5) {
  let currentUrl = url;
  let currentOpts = { ...options, redirect: 'manual' };

  for (let step = 0; step <= maxRedirects; step++) {
    const headers = {
      ...buildHeaders(jarToString(jar), options.referer || currentUrl),
      ...(currentOpts.headers || {})
    };
    const res = await fetch(currentUrl, { ...currentOpts, headers });
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    mergeCookies(jar, setCookies);

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) return { res, finalUrl: currentUrl, jar };
      currentUrl = new URL(loc, currentUrl).href;
      // Sau redirect 302/303 đổi về GET
      currentOpts = { method: 'GET', redirect: 'manual' };
      continue;
    }
    return { res, finalUrl: currentUrl, jar };
  }
  throw new Error('Quá nhiều lượt chuyển hướng.');
}

// Tự động đăng nhập bằng Mã nhân viên + Mật khẩu + CSRF Token
async function loginWithCredentials(username, password) {
  const jar = {};
  const { res: getRes, finalUrl: loginPageUrl } = await fetchWithCookies(`${BASE_URL}/tin-chua-doc`, { method: 'GET' }, jar);
  const loginHtml = await getRes.text();
  const $ = cheerio.load(loginHtml);

  const csrfToken = $('input[name="user[_csrf_token]"]').val() || '';
  const formActionAttr = $('#contact-form').attr('action') || $('form').first().attr('action') || '';
  const postUrl = formActionAttr ? new URL(formActionAttr, loginPageUrl).href : loginPageUrl;

  const form = new FormData();
  if (csrfToken) form.append('user[_csrf_token]', csrfToken);
  form.append('user[email]', username);
  form.append('user[password]', password);
  form.append('user[remember_login]', 'on');

  const { res: postRes, finalUrl: afterPostUrl } = await fetchWithCookies(
    postUrl,
    {
      method: 'POST',
      body: form,
      referer: loginPageUrl
    },
    jar
  );

  const afterHtml = await postRes.text();
  const $after = cheerio.load(afterHtml);

  // Nếu vẫn còn ô nhập mật khẩu => đăng nhập thất bại
  if ($after('#user_password').length > 0) {
    const errText = $after('.error_list li, .alert-danger, .error').first().text().replace(/\s+/g, ' ').trim();
    throw new Error(errText || 'Sai mã nhân viên hoặc mật khẩu Thông tin nhân sự.');
  }

  return {
    cookie: jarToString(jar),
    afterUrl: afterPostUrl,
    afterHtml
  };
}


// Tra cứu Chức danh & Đơn vị tự động qua Trợ lý AI (via.congtrinhviettel.com.vn)
async function lookupProfileFromViaAI(queryText) {
  const APP_CODE = 'b6BOFi0lHnxsFRQj';
  const VIA_BASE = 'https://via.congtrinhviettel.com.vn/api';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);

  try {
    const passRes = await fetch(`${VIA_BASE}/passport?appCode=${APP_CODE}`, {
      method: 'GET',
      headers: {
        'X-App-Code': APP_CODE,
        'Referer': `${BASE_URL}/`
      },
      signal: controller.signal
    });
    if (!passRes.ok) return null;
    const passData = await passRes.json();
    const token = passData.access_token;
    if (!token) return null;

    const chatRes = await fetch(`${VIA_BASE}/chat-messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'X-App-Code': APP_CODE,
        'Referer': `${BASE_URL}/`
      },
      body: JSON.stringify({
        inputs: {},
        query: queryText,
        response_mode: 'streaming',
        conversation_id: '',
        files: []
      }),
      signal: controller.signal
    });
    if (!chatRes.ok) return null;

    const rawText = await chatRes.text();
    let fullAnswer = '';
    for (const line of rawText.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;
      try {
        const evt = JSON.parse(jsonStr);
        if (typeof evt.answer === 'string') {
          fullAnswer += evt.answer;
        }
      } catch (e) {}
    }

    if (!fullAnswer) return null;
    const clean = fullAnswer.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

    const result = {};
    const nameMatch = clean.match(/([A-ZÀ-Ỹ][^()\n]{2,50})\s*\(mã nhân viên/i);
    if (nameMatch) result.fullName = nameMatch[1].replace(/^[^a-zA-ZÀ-ỹ]+/, '').trim();

    const roleMatch = clean.match(/chức danh\s+([^.\n]+)/i);
    if (roleMatch) result.role = roleMatch[1].trim();

    const unitMatch = clean.match(/Đơn vị:\s*([^.\n]+)/i);
    if (unitMatch) {
      const parts = unitMatch[1].split(';').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 1) {
        result.unit = parts[parts.length - 1];
        result.dept = parts[0];
      } else if (parts.length === 1) {
        result.unit = parts[0];
      }
      const provMatch = result.unit && result.unit.match(/Viettel\s+([A-ZÀ-Ỹ][^;,.]+)/i);
      if (provMatch) result.province = provMatch[1].trim();
    }

    return Object.keys(result).length > 0 ? result : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function parseUnreadArticles(html) {
  const $ = cheerio.load(html);
  const isLoginPage = $('#user_password').length > 0;

  // Thử lấy tên hiển thị người dùng trên thanh menu nếu có
  let profileName = '';
  const reqMenuLink = $('a[href*="tin-chua-doc"]').filter((_, el) => $(el).text().toLowerCase().includes('tin phải đọc')).first();
  if (reqMenuLink.length) {
    const parentUl = reqMenuLink.closest('ul');
    const toggle = parentUl.length ? parentUl.prevAll('a, button, .dropdown-toggle').first() : reqMenuLink.closest('.dropdown, li').find('> a, > button').first();
    if (toggle.length) {
      profileName = toggle.clone().find('span.badge, .badge, .label, i').remove().end().text().replace(/\d+/g, '').replace(/\s+/g, ' ').trim();
    }
  }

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

  return { isLoginPage, profileName, articles };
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

  const paragraphs = [];
  $('article p, .detail-content p, .content-detail p, .mdl-detail p, main p').each((_, p) => {
    const t = $(p).text().replace(/\s+/g, ' ').trim();
    if (t.length >= 40 && !t.startsWith('Thứ ')) paragraphs.push(t);
  });

  const summary = paragraphs.slice(0, 2).join(' ') || fallbackSnippet || `Đã đọc bài: ${fallbackTitle}`;
  return { hasQuiz, summary: summary.slice(0, 320) };
}

async function fetchUnreadForUser(user) {
  if (!user.cookie && user.passwordSaved) {
    const loginRes = await loginWithCredentials(user.username, user.passwordSaved);
    user.cookie = loginRes.cookie;
  }
  if (!user.cookie) {
    throw new Error('Vui lòng đăng nhập tài khoản Người Đồng Hành trước.');
  }

  const jar = stringToJar(user.cookie);
  const { res, finalUrl } = await fetchWithCookies(`${BASE_URL}/tin-chua-doc`, { method: 'GET' }, jar);
  if (!res.ok) throw new Error(`Không truy cập được trang (HTTP ${res.status}).`);

  let html = await res.text();
  let parsed = parseUnreadArticles(html);

  // Nếu cookie hết hạn nhưng đã lưu mật khẩu -> tự đăng nhập lại
  if ((parsed.isLoginPage || finalUrl.includes('dang-nhap')) && user.passwordSaved) {
    const loginRes = await loginWithCredentials(user.username, user.passwordSaved);
    user.cookie = loginRes.cookie;
    const retry = await fetchWithCookies(`${BASE_URL}/tin-chua-doc`, { method: 'GET' }, stringToJar(user.cookie));
    html = await retry.res.text();
    parsed = parseUnreadArticles(html);
  }

  if (parsed.isLoginPage) {
    throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }

  if (parsed.profileName && parsed.profileName.length >= 3 && (user.fullName === user.username || user.fullName === 'Văn hóa doanh nghiệp')) {
    user.fullName = parsed.profileName;
  }

  user.unreadCount = parsed.articles.length;
  user.lastSyncAt = new Date().toISOString();
  return parsed.articles;
}

async function runAutoReadForUser(user) {
  const articles = await fetchUnreadForUser(user);
  if (articles.length === 0) {
    return { total: 0, readNow: 0, quizArticles: [], summaries: [] };
  }

  let readNow = 0;
  const newSummaries = [];
  const quizArticles = [];
  const jar = stringToJar(user.cookie);

  for (const item of articles) {
    try {
      const { res } = await fetchWithCookies(item.url, { method: 'GET' }, jar);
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

  user.cookie = jarToString(jar);
  user.readCount += readNow;
  user.runsCount += 1;
  user.quizArticles = quizArticles;
  user.summaries = [...newSummaries, ...(user.summaries || [])].slice(0, 40);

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
  const { cookie, passwordSaved, ...rest } = u;
  return {
    ...rest,
    hasCookie: Boolean(cookie && cookie.length > 10),
    hasPassword: Boolean(passwordSaved)
  };
}

// API Đăng nhập trực tiếp bằng Mã nhân viên + Mật khẩu
app.post('/api/login', async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const rememberForAuto = Boolean(req.body.rememberForAuto);

  if (!username || !password) {
    return res.status(400).json({ ok: false, error: 'Vui lòng nhập đầy đủ mã nhân viên và mật khẩu.' });
  }

  const store = loadStore();
  const user = getOrCreateUser(store, username);

  try {
    const loginRes = await loginWithCredentials(username, password);
    user.cookie = loginRes.cookie;
    if (rememberForAuto) {
      user.passwordSaved = password;
    }
    const articles = await fetchUnreadForUser(user);
    if (!user.unit || user.unit === 'Chưa cập nhật' || user.unit === 'Tổng Công ty Công trình Viettel') {
      const aiProfile = await lookupProfileFromViaAI(user.username);
      if (aiProfile) {
        if (aiProfile.fullName) user.fullName = aiProfile.fullName;
        if (aiProfile.role) user.role = aiProfile.role;
        if (aiProfile.unit) user.unit = aiProfile.unit;
        if (aiProfile.dept) user.dept = aiProfile.dept;
        if (aiProfile.province) user.province = aiProfile.province;
      }
    }
    saveStore(store);
    res.json({ ok: true, user: sanitizeUser(user), articles });
  } catch (err) {
    res.status(401).json({ ok: false, error: err.message });
  }
});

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
    if (!user.unit || user.unit === 'Chưa cập nhật' || user.unit === 'Tổng Công ty Công trình Viettel') {
      const aiProfile = await lookupProfileFromViaAI(user.username);
      if (aiProfile) {
        if (aiProfile.fullName) user.fullName = aiProfile.fullName;
        if (aiProfile.role) user.role = aiProfile.role;
        if (aiProfile.unit) user.unit = aiProfile.unit;
        if (aiProfile.dept) user.dept = aiProfile.dept;
        if (aiProfile.province) user.province = aiProfile.province;
      }
    }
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
    if (!user.unit || user.unit === 'Chưa cập nhật' || user.unit === 'Tổng Công ty Công trình Viettel') {
      const aiProfile = await lookupProfileFromViaAI(user.username);
      if (aiProfile) {
        if (aiProfile.fullName) user.fullName = aiProfile.fullName;
        if (aiProfile.role) user.role = aiProfile.role;
        if (aiProfile.unit) user.unit = aiProfile.unit;
        if (aiProfile.dept) user.dept = aiProfile.dept;
        if (aiProfile.province) user.province = aiProfile.province;
      }
    }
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
    if (u.dailyEnabled && (u.cookie || u.passwordSaved) && u.scheduleTime === hhmm && u.lastAutoRunDate !== today) {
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
