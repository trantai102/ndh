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
  const key = (username || '').trim().toLowerCase();
  if (!store.users[key]) {
    store.users[key] = {
      username: key,
      fullName: key,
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
      quizArticles: []
    };
  }
  return store.users[key];
}

function mergeCookies(jar, setCookieHeaders) {
  if (!Array.isArray(setCookieHeaders)) return;
  for (const raw of setCookieHeaders) {
    const firstPart = String(raw).split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      jar[firstPart.slice(0, eqIdx).trim()] = firstPart.slice(eqIdx + 1).trim();
    }
  }
}

function jarToString(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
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
    let res;
    try {
      res = await fetch(currentUrl, { ...currentOpts, headers, signal: AbortSignal.timeout(15000) });
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new Error('Máy chủ nguoidonghanh.viettel.vn phản hồi quá lâu (quá 15 giây). Vui lòng thử lại.');
      }
      throw new Error('Không kết nối được tới nguoidonghanh.viettel.vn: ' + err.message);
    }
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    mergeCookies(jar, setCookies);

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) return { res, finalUrl: currentUrl, jar };
      currentUrl = new URL(loc, currentUrl).href;
      currentOpts = { method: 'GET', redirect: 'manual' };
      continue;
    }
    return { res, finalUrl: currentUrl, jar };
  }
  throw new Error('Quá nhiều lượt chuyển hướng.');
}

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
    { method: 'POST', body: form, referer: loginPageUrl },
    jar
  );

  const afterHtml = await postRes.text();
  const $after = cheerio.load(afterHtml);

  if ($after('#user_password').length > 0) {
    const errText = $after('.error_list li, .alert-danger, .error').first().text().replace(/\s+/g, ' ').trim();
    throw new Error(errText || 'Sai mã nhân viên hoặc mật khẩu Thông tin nhân sự.');
  }

  return { cookie: jarToString(jar), afterUrl: afterPostUrl };
}

function parseUnreadArticles(html) {
  const $ = cheerio.load(html);
  const isLoginPage = $('#user_password').length > 0;

  let profileName = '';
  let badgeCount = null;
  const reqMenuLink = $('a[href*="tin-chua-doc"]').filter((_, el) => $(el).text().toLowerCase().includes('tin phải đọc')).first();
  if (reqMenuLink.length) {
    const badgeMatch = reqMenuLink.text().match(/\d+/);
    if (badgeMatch) badgeCount = parseInt(badgeMatch[0], 10);

    const parentUl = reqMenuLink.closest('ul');
    const toggle = parentUl.length ? parentUl.prevAll('a, button, .dropdown-toggle').first() : reqMenuLink.closest('.dropdown, li').find('> a, > button').first();
    if (toggle.length) {
      profileName = toggle.clone().find('span.badge, .badge, .label, i').remove().end().text().replace(/\d+/g, '').replace(/\s+/g, ' ').trim();
    }
  }

  // Kiểm tra các trang phân trang (?page=2, ?page=3...)
  let maxPage = 1;
  $('a[href*="page="]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const m = href.match(/[?&]page=(\d+)/);
    if (m) {
      const p = parseInt(m[1], 10);
      if (p > maxPage && p <= 20) maxPage = p;
    }
  });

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
    articles.push({ url: fullUrl, title: title || fullUrl, time });
  });

  return { isLoginPage, profileName, badgeCount, maxPage, articles };
}

// Kiểm tra & tự động hoàn thành khảo sát (.region-surrvey)
function checkHasQuiz(html) {
  const $ = cheerio.load(html);
  if ($('.region-surrvey').length > 0) return true;
  $('header, nav, footer, aside, script, style').remove();
  const radioCount = $('input[type="radio"]').length;
  const hasQuizEl = $('[class*="quiz"], [id*="quiz"], [class*="question"], [id*="question"], [class*="cau-hoi"], [class*="survey"]').length > 0;
  const lower = $('body').text().toLowerCase();
  const hasQuizKeyword = ['trả lời câu hỏi', 'gửi câu trả lời', 'nộp bài', 'chọn đáp án', 'câu hỏi kiểm tra'].some((kw) => lower.includes(kw));
  return radioCount >= 2 || hasQuizEl || hasQuizKeyword;
}

async function autoSubmitSurveyIfPresent(html, articleUrl, jar) {
  const $ = cheerio.load(html);
  const survey = $('.region-surrvey');
  if (survey.length === 0) return { hasSurvey: false, solved: false };

  const vccSurveyId = $('#vcc_survey_id').val() || '';
  const vccSurveyName = $('#vcc_survey_name').val() || '';
  const numberPass = $('#number_pass').val() || '0';
  const slugArticle = $('#slug_article').val() || '';
  const slDaKhaoSat = parseInt($('#SLDaKhaoSat').val() || '0', 10) || 0;
  const numberAllow = parseInt($('#number_allow').val() || '10', 10) || 10;

  if (!vccSurveyId || slDaKhaoSat >= numberAllow) {
    return { hasSurvey: true, solved: false };
  }

  const empMatch = html.match(/log\.employee_code\s*=\s*['"]?(\d+)['"]?/);
  const employeeCode = empMatch ? Number(empMatch[1]) : '';

  const questions = survey.find('.question');
  if (questions.length === 0) {
    return { hasSurvey: true, solved: false };
  }

  let countCorrect = 0;
  let attemptLogList = [];
  const textAnswersToSave = [];

  questions.each((i, qEl) => {
    const q = $(qEl);
    const questionId = (q.attr('id') || '').replace('question_', '');
    const questionName = q.find('.title-question').first().text().trim();
    const textareas = q.find('textarea');

    if (textareas.length > 0) {
      const answerVal = 'Đã đọc và tiếp thu đầy đủ nội dung bài viết.';
      countCorrect += 1;
      attemptLogList.push({
        vcc_survey_id: vccSurveyId,
        attempt_no: slDaKhaoSat + 1,
        question_id: questionId,
        answer_id: '',
        question_name: questionName,
        answer_name: answerVal,
        is_correct: 1,
        question_order: i + 1,
        employee_code: employeeCode
      });
      textAnswersToSave.push({
        vccSurveyId,
        vccSurveyQuestionId: q.find('#vcc_survey_question_id').val() || questionId,
        vccSurveyName,
        vccSurveyQuestionName: q.find('#vcc_survey_question_name').val() || questionName,
        answer: answerVal
      });
    } else {
      let answerIds = [];
      let answerTexts = [];
      const correctInputs = q.find('input[correct="1"]');
      const chosenInputs = correctInputs.length > 0 ? correctInputs : q.find('input[type="radio"], input[type="checkbox"]').first();

      chosenInputs.each((_, inp) => {
        const id = ($(inp).attr('id') || '').replace('answer_', '');
        if (id) answerIds.push(id);
        const txt = $(inp).siblings('p').first().text().trim() || $(inp).parent().text().trim();
        if (txt) answerTexts.push(txt);
      });

      const isCorrect = correctInputs.length > 0 ? 1 : 0;
      if (isCorrect) countCorrect += 1;

      attemptLogList.push({
        vcc_survey_id: vccSurveyId,
        attempt_no: slDaKhaoSat + 1,
        question_id: questionId,
        answer_id: answerIds.join(','),
        question_name: questionName,
        answer_name: answerTexts.join(','),
        is_correct: isCorrect,
        question_order: i + 1,
        employee_code: employeeCode
      });
    }
  });

  attemptLogList.sort((a, b) => Number(a.question_id) - Number(b.question_id));
  attemptLogList.forEach((item, idx) => { item.question_order = idx + 1; });

  const form = new FormData();
  form.append('number_question', String(questions.length));
  form.append('number_correct', String(countCorrect));
  form.append('number_pass', String(numberPass));
  form.append('slug_article', String(slugArticle));
  form.append('url', String(articleUrl));
  form.append('vcc_survey_id', String(vccSurveyId));
  form.append('attemptLogList', JSON.stringify(attemptLogList));

  const { res: saveRes } = await fetchWithCookies(
    `${BASE_URL}/index.php/moduleArticle/SaveResultSurvey`,
    { method: 'POST', body: form, referer: articleUrl },
    jar
  );

  if (!saveRes.ok) return { hasSurvey: true, solved: false };
  const saveText = await saveRes.text();
  let ok = false;
  try {
    const parsed = JSON.parse(saveText);
    ok = parsed && parsed.status === 'OK';
  } catch (e) {}

  if (ok && countCorrect >= Number(numberPass) && textAnswersToSave.length > 0) {
    for (const ta of textAnswersToSave) {
      const f2 = new FormData();
      f2.append('vccSurveyId', ta.vccSurveyId);
      f2.append('vccSurveyQuestionId', ta.vccSurveyQuestionId);
      f2.append('vccSurveyName', ta.vccSurveyName);
      f2.append('vccSurveyQuestionName', ta.vccSurveyQuestionName);
      f2.append('answer', ta.answer);
      await fetchWithCookies(
        `${BASE_URL}/index.php/moduleArticle/SaveAnswerSurvey`,
        { method: 'POST', body: f2, referer: articleUrl },
        jar
      ).catch(() => {});
    }
  }

  return { hasSurvey: true, solved: ok && countCorrect >= Number(numberPass) };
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

  if (parsed.profileName && parsed.profileName.length >= 3) {
    user.fullName = parsed.profileName;
  }

  // Gom tất cả bài viết từ trang 1 đến các trang tiếp theo (nếu có nhiều hơn 10 bài)
  const allArticles = [...parsed.articles];
  const seenUrls = new Set(allArticles.map((a) => a.url));
  const totalPagesEstimate = parsed.badgeCount && parsed.articles.length > 0
    ? Math.max(parsed.maxPage, Math.ceil(parsed.badgeCount / parsed.articles.length))
    : parsed.maxPage;

  for (let page = 2; page <= Math.min(totalPagesEstimate, 20); page++) {
    try {
      const { res: pRes } = await fetchWithCookies(`${BASE_URL}/tin-chua-doc?page=${page}`, { method: 'GET' }, jar);
      if (!pRes.ok) break;
      const pHtml = await pRes.text();
      const pParsed = parseUnreadArticles(pHtml);
      let added = 0;
      for (const item of pParsed.articles) {
        if (!seenUrls.has(item.url)) {
          seenUrls.add(item.url);
          allArticles.push(item);
          added += 1;
        }
      }
      if (added === 0) break;
    } catch (e) {
      break;
    }
  }

  user.unreadCount = parsed.badgeCount !== null ? Math.max(allArticles.length, parsed.badgeCount) : allArticles.length;
  user.lastSyncAt = new Date().toISOString();
  return allArticles;
}

async function runAutoReadForUser(user) {
  const articles = await fetchUnreadForUser(user);
  if (articles.length === 0) {
    user.quizArticles = [];
    return { total: 0, readNow: 0, quizArticles: [] };
  }

  let readNow = 0;
  const quizArticles = [];
  const jar = stringToJar(user.cookie);

  let surveySolved = 0;

  for (const item of articles) {
    try {
      const { res } = await fetchWithCookies(item.url, { method: 'GET' }, jar);
      if (!res.ok) continue;
      const html = await res.text();
      readNow += 1;

      const surveyRes = await autoSubmitSurveyIfPresent(html, item.url, jar);
      if (surveyRes.hasSurvey) {
        if (surveyRes.solved) {
          surveySolved += 1;
        } else {
          quizArticles.push({ title: item.title, url: item.url, time: item.time });
        }
      } else if (checkHasQuiz(html)) {
        quizArticles.push({ title: item.title, url: item.url, time: item.time });
      }
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 150));
  }

  user.cookie = jarToString(jar);
  user.readCount += readNow;
  user.runsCount += 1;
  user.quizArticles = quizArticles;

  try {
    const remaining = await fetchUnreadForUser(user);
    user.unreadCount = remaining.length;
  } catch (e) {
    user.unreadCount = quizArticles.length;
  }

  return { total: articles.length, readNow, surveySolved, quizArticles };
}

function sanitizeUser(u) {
  const { cookie, passwordSaved, ...rest } = u;
  return {
    ...rest,
    hasCookie: Boolean(cookie && cookie.length > 10),
    hasPassword: Boolean(passwordSaved)
  };
}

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
    if (rememberForAuto) user.passwordSaved = password;
    const articles = await fetchUnreadForUser(user);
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
    if (u.dailyEnabled && (u.cookie || u.passwordSaved) && u.scheduleTime === hhmm && u.lastAutoRunDate !== today) {
      u.lastAutoRunDate = today;
      changed = true;
      try {
        await runAutoReadForUser(u);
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
