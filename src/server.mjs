// Реалізація EXPRESS сервера відповідно до завдання, описаного у файлі ASSIGNMENT.md
// Кодування: UTF-8

// Імпортуємо необхідні модулі
import express from 'express';
import session from 'express-session';
import path from 'path';
import { fileURLToPath } from 'url';
import pug from 'pug';
import ejs from 'ejs';
import cookieParser from 'cookie-parser';
import favicon from 'serve-favicon';
import passport from 'passport';
import { Strategy as LocalStrategy } from 'passport-local';
import bcrypt from 'bcryptjs';
import morgan from 'morgan';

// Mongo helper-модуль (без Mongoose)
import {
  connectMongo,
  getCollection,
  normalizeFilterIds,
  assertNoOperators,
} from './db/mongo.mjs';

// Створюємо EXPRESS сервер
const app = express();

/**
 * ====== РЕЖИМИ СУМІСНОСТІ (ENV) ======
 * DELETE_MODE:
 *   - 'text' → повертати 200 і фразу "Delete ... by Id route: {id}"
 *   - будь-що інше → RESTful 204 No Content (за замовчуванням)
 *
 * Підключення до MongoDB:
 *   - MONGODB_URI (обов'язково для Mongo-функцій)
 *   - MONGODB_DB (за замовчуванням 'express_app')
 *   - MONGODB_COLLECTION (за замовчуванням 'mongoarticles')
 */
const DELETE_MODE = process.env.DELETE_MODE === 'text' ? 'text' : '204';
const MONGODB_URI = process.env.MONGODB_URI || '';
const MONGODB_DB = process.env.MONGODB_DB || 'express_app';
const MONGODB_COLLECTION = process.env.MONGODB_COLLECTION || 'mongoarticles';

// Парсинг JSON та форм
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

// Акуратний 400 для кривого JSON (замість глобального 500)
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    res.type('text/plain; charset=utf-8');
    return res.status(400).send('Bad Request');
  }
  return next(err);
});

// Сесії (для демо; у продакшні використовуйте зовнішній store)
app.use(
  session({
    name: 'sid',
    secret: process.env.SESSION_SECRET || 'dev-secret',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax' },
  })
);

// Passport (Local)
const authUsers = new Map(); // { email -> { id, email, passwordHash, role } }
let authSeq = 1;

passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser((id, done) => {
  for (const u of authUsers.values()) if (u.id === id) return done(null, u);
  done(null, false);
});

passport.use(
  new LocalStrategy(
    { usernameField: 'email', passwordField: 'password' },
    (email, password, done) => {
      const user = authUsers.get(String(email).toLowerCase().trim());
      if (!user) return done(null, false, { message: 'Unauthorize' });
      if (!bcrypt.compareSync(password, user.passwordHash))
        return done(null, false, { message: 'Unauthorize' });
      return done(null, user);
    }
  )
);

app.use(passport.initialize());
app.use(passport.session());

// Примітивний кореляційний ID для логів + логи
let rid = 0;
app.use((req, _res, next) => {
  req.id = (++rid).toString().padStart(6, '0');
  next();
});
app.use(morgan('tiny'));

// ---- View engines + статика ----
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.resolve(path.dirname(__filename));

app.engine('pug', pug.__express);
app.engine('ejs', ejs.__express);

app.set('views', [
  path.join(__dirname, 'views', 'pug'),
  path.join(__dirname, 'views', 'ejs'),
]); // не ставимо global view engine — рендеримо за розширенням

// favicon + статика
const faviconPath = path.join(__dirname, 'public', 'favicon.ico');
try {
  app.use(favicon(faviconPath));
} catch (_) {
  // якщо немає — просто пропускаємо
}
app.use(
  '/public',
  express.static(path.join(__dirname, 'public'), { fallthrough: true })
);

// ---- Контент-неґоціація: HTML vs text/plain ----
function wantsHtml(req) {
  if (
    typeof req.query?.view === 'string' &&
    req.query.view.toLowerCase() === 'html'
  )
    return true;
  return req.accepts(['html', 'text']) === 'html';
}

// Встановлюємо тип відповіді залежно від запиту (HTML для сторінок, text для тестів/CLI)
app.use((req, res, next) => {
  if (wantsHtml(req)) {
    res.type('text/html; charset=utf-8');
  } else {
    res.type('text/plain; charset=utf-8');
  }
  next();
});

// --------- МІДЛВАРИ ---------
function ensureLoggedInHtml(req, res, next) {
  if (wantsHtml(req) && !req.isAuthenticated?.()) {
    // Для HTML — українське повідомлення на головній
    req.session.flash = { type: 'error', text: 'Потрібно увійти до системи' };
    return res.redirect(303, '/');
  }
  return next();
}

// --------- "МОДЕЛІ" (in-memory Users) ---------
const users = new Map();
let userSeq = 1;
// системний запис (не показується у списках)
users.set(0, {
  id: 0,
  surname: 'System',
  firstName: 'User',
  email: '',
  info: '',
  name: 'System User',
});

// ---- Flash helper для HTML
function pullFlash(req) {
  const f = req.session.flash;
  delete req.session.flash;
  return f;
}

// ---------- АВТЕНТИФІКАЦІЯ (HTML форми) ----------
app.get('/auth/login', (req, res) => {
  if (!wantsHtml(req)) return res.status(404).send('Not Found');
  return res.status(200).render('auth-login.pug', {
    title: 'Login',
    theme: req.cookies?.theme || 'light',
    flash: pullFlash(req),
    currentUser: req.user || null,
  });
});

app.post(
  '/auth/login',
  passport.authenticate('local', {
    failureRedirect: '/',
    failureMessage: true,
  }),
  (req, res) => {
    if (wantsHtml(req)) {
      req.session.flash = { type: 'ok', text: 'Logged in' };
      return res.redirect(303, '/');
    }
    return res.status(200).send('Logged in');
  }
);

app.get('/auth/register', (req, res) => {
  if (!wantsHtml(req)) return res.status(404).send('Not Found');
  return res.status(200).render('auth-register.pug', {
    title: 'Register',
    theme: req.cookies?.theme || 'light',
    flash: pullFlash(req),
    currentUser: req.user || null,
  });
});

app.post('/auth/register', (req, res) => {
  const { email, password, role } = req.body || {};
  const e = String(email || '').toLowerCase().trim();
  if (!e || !password) {
    if (wantsHtml(req)) {
      req.session.flash = { type: 'error', text: 'Вкажіть email і пароль' };
      return res.redirect(303, '/auth/register');
    }
    return res.status(400).send('Bad Request');
  }
  if (authUsers.has(e)) {
    if (wantsHtml(req)) {
      req.session.flash = { type: 'error', text: 'Користувач вже існує' };
      return res.redirect(303, '/auth/register');
    }
    return res.status(400).send('Bad Request');
  }
  const hash = bcrypt.hashSync(password, 8);
  const user = { id: authSeq++, email: e, passwordHash: hash, role: role || 'user' };
  authUsers.set(e, user);
  if (wantsHtml(req)) {
    req.session.flash = { type: 'ok', text: 'Registered' };
    return res.redirect(303, '/auth/login');
  }
  return res.status(201).send('Registered');
});

app.post('/auth/logout', (req, res, next) => {
  if (!req.isAuthenticated?.()) {
    if (wantsHtml(req)) {
      req.session.flash = { type: 'error', text: 'Ви не залогінені' };
      return res.redirect(303, '/');
    }
    return res.status(401).send('Unauthorize');
  }
  req.logout(err => {
    if (err) return next(err);
    req.session.destroy(() => {
      res.clearCookie('sid');
      if (wantsHtml(req)) return res.redirect(303, '/');
      return res.status(204).end();
    });
  });
});

// ---------- ПЕРЕМИКАЧ ТЕМИ ----------
app.post('/preferences/theme', (req, res) => {
  const theme = String(req.body?.theme || '').toLowerCase();
  const allowed = new Set(['light', 'dark', 'auto']);
  const value = allowed.has(theme) ? theme : 'light';
  res.cookie('theme', value, { httpOnly: false, sameSite: 'lax', maxAge: 31536000000 });
  if (wantsHtml(req)) {
    const back = req.get('referer') || '/';
    return res.redirect(303, back);
  }
  return res.status(200).send('Theme saved');
});

// ---------- ГОЛОВНА ----------
app.get('/', (req, res) => {
  if (!wantsHtml(req)) return res.status(200).send('Get root route');
  return res.status(200).render('main.pug', {
    title: 'Main',
    theme: req.cookies?.theme || 'light',
    flash: pullFlash(req),
    currentUser: req.user || null,
  });
});

// ---------- USERS (PUG, in-memory; тільки для залогінених у HTML) ----------
const usersRouter = express.Router();

function validateUserFormBody(req, res, next) {
  const { surname, firstName } = req.body || {};
  if (typeof surname !== 'string' || !surname.trim() || typeof firstName !== 'string' || !firstName.trim()) {
    return res.status(400).send('Bad Request');
  }
  next();
}

usersRouter.get('/', ensureLoggedInHtml, (req, res) => {
  if (!wantsHtml(req)) return res.status(200).send('Get users route');
  const list = Array.from(users.values()).filter(u => u.id !== 0).sort((a, b) => a.id - b.id);
  return res.status(200).render('users-index.pug', {
    title: 'Users',
    users: list,
    theme: req.cookies?.theme || 'light',
    flash: pullFlash(req),
    currentUser: req.user || null,
  });
});

usersRouter.post('/', ensureLoggedInHtml, validateUserFormBody, (req, res) => {
  const { surname, firstName, email = '', info = '' } = req.body;
  const id = userSeq++;
  users.set(id, { id, surname: surname.trim(), firstName: firstName.trim(), email: String(email || ''), info: String(info || ''), name: `${surname.trim()} ${firstName.trim()}` });
  if (wantsHtml(req)) {
    req.session.flash = { type: 'ok', text: 'Post users route' };
    return res.redirect(303, '/users');
  }
  return res.status(201).send('Post users route');
});

usersRouter.get('/:userId', ensureLoggedInHtml, (req, res) => {
  const { userId } = req.params;
  if (!/^\d+$/.test(String(userId))) return res.status(404).send(wantsHtml(req) ? 'Not Found' : 'Not Found');
  const id = Number(userId);

  if (!wantsHtml(req)) return res.status(200).send(`Get user by Id route: ${userId}`);

  const entity = users.get(id);
  if (!entity) {
    res.status(404);
    return res.render('users-not-found.pug', {
      title: 'User not found',
      id,
      theme: req.cookies?.theme || 'light',
      flash: pullFlash(req),
      currentUser: req.user || null,
    });
  }
  return res.status(200).render('users-show.pug', {
    title: `User ${id}`,
    user: entity,
    theme: req.cookies?.theme || 'light',
    flash: pullFlash(req),
    currentUser: req.user || null,
  });
});

usersRouter.put('/:userId', (req, res) => {
  const { userId } = req.params;
  if (!/^\d+$/.test(String(userId))) return res.status(404).send('Not Found');
  const id = Number(userId);
  const name = typeof req.body?.name === 'string' && req.body.name.trim();
  if (!name) return res.status(400).send('Bad Request');
  users.set(id, { id, surname: name, firstName: '', email: '', info: '', name });
  return res.status(200).send(`Put user by Id route: ${userId}`);
});

usersRouter.delete('/:userId', (req, res) => {
  const { userId } = req.params;
  if (!/^\d+$/.test(String(userId))) return res.status(404).send('Not Found');
  const id = Number(userId);
  if (id !== 0) users.delete(id);
  if (DELETE_MODE === 'text') return res.status(200).send(`Delete user by Id route: ${userId}`);
  return res.status(204).end();
});

app.use('/users', usersRouter);

// ---------- ARTICLES (EJS, MongoDB; HTML доступ — тільки залогіненим) ----------
if (!MONGODB_URI) {
  console.warn('[mongo] MONGODB_URI is not set. Mongo routes will show empty data.');
} else {
  await connectMongo(MONGODB_URI, MONGODB_DB);
}

const articlesRouter = express.Router();

function validateArticleForm(req, res, next) {
  const { title } = req.body || {};
  if (typeof title !== 'string' || !title.trim()) return res.status(400).send('Bad Request');
  next();
}

articlesRouter.get('/', ensureLoggedInHtml, async (req, res) => {
  if (!wantsHtml(req)) return res.status(200).send('Get articles route');
  const col = getCollection(MONGODB_COLLECTION);
  if (!col) {
    return res.status(200).render('layout.ejs', {
      title: 'Articles',
      body: `<section class="card"><h2>Articles</h2><p>Підключення до бази не налаштовано.</p></section>`,
      theme: req.cookies?.theme || 'light',
      flash: pullFlash(req),
      currentUser: req.user || null,
    });
  }
  const docs = await col.find({}, { sort: { createdAt: -1 } }).toArray();
  return ejs.renderFile(
    path.join(__dirname, 'views', 'ejs', 'articles-index.ejs'),
    { title: 'Articles', articles: docs, msg: (pullFlash(req)?.text || null) },
    (err, html) => {
      if (err) {
        console.error(err);
        return res.status(500).send('Internal Server Error');
      }
      return res.status(200).render('layout.ejs', {
        title: 'Articles',
        body: html,
        theme: req.cookies?.theme || 'light',
        flash: null,
        currentUser: req.user || null,
      });
    }
  );
});

articlesRouter.post('/', ensureLoggedInHtml, validateArticleForm, async (req, res) => {
  const col = getCollection(MONGODB_COLLECTION);
  if (!col) return res.status(500).send('Internal Server Error');
  const { title, body = '' } = req.body;
  await col.insertOne({ title: title.trim(), body: String(body || ''), createdAt: new Date() });
  if (wantsHtml(req)) {
    req.session.flash = { type: 'ok', text: 'Post articles route' };
    return res.redirect(303, '/articles');
  }
  return res.status(201).send('Post articles route');
});

articlesRouter.get('/:articleId', ensureLoggedInHtml, async (req, res) => {
  const { articleId } = req.params;
  if (!wantsHtml(req)) return res.status(200).send(`Get article by Id route: ${articleId}`);

  const col = getCollection(MONGODB_COLLECTION);
  if (!col) return res.status(500).send('Internal Server Error');

  try {
    const { ObjectId } = await import('mongodb');
    const _id = new ObjectId(String(articleId));
    const entity = await col.findOne({ _id });
    if (!entity) {
      return ejs.renderFile(
        path.join(__dirname, 'views', 'ejs', 'articles-not-found.ejs'),
        { title: 'Article not found', id: articleId },
        (err, html) => {
          if (err) {
            console.error(err);
            return res.status(500).send('Internal Server Error');
          }
          res.status(404).render('layout.ejs', {
            title: 'Article not found',
            body: html,
            theme: req.cookies?.theme || 'light',
            flash: null,
            currentUser: req.user || null,
          });
        }
      );
    }
    return ejs.renderFile(
      path.join(__dirname, 'views', 'ejs', 'articles-show.ejs'),
      { title: `Article ${entity._id}`, article: entity },
      (err, html) => {
        if (err) {
          console.error(err);
          return res.status(500).send('Internal Server Error');
        }
        return res.status(200).render('layout.ejs', {
          title: `Article ${entity._id}`,
          body: html,
          theme: req.cookies?.theme || 'light',
          flash: null,
          currentUser: req.user || null,
        });
      }
    );
  } catch {
    return ejs.renderFile(
      path.join(__dirname, 'views', 'ejs', 'articles-not-found.ejs'),
      { title: 'Article not found', id: articleId },
      (err, html) => {
        if (err) {
          console.error(err);
          return res.status(500).send('Internal Server Error');
        }
        res.status(404).render('layout.ejs', {
          title: 'Article not found',
          body: html,
          theme: req.cookies?.theme || 'light',
          flash: null,
          currentUser: req.user || null,
        });
      }
    );
  }
});

articlesRouter.put('/:articleId', (req, res) => {
  const { articleId } = req.params;
  const title = typeof req.body?.title === 'string' && req.body.title.trim();
  if (!title) return res.status(400).send('Bad Request');
  return res.status(200).send(`Put article by Id route: ${articleId}`);
});

articlesRouter.delete('/:articleId', (req, res) => {
  const { articleId } = req.params;
  if (DELETE_MODE === 'text') return res.status(200).send(`Delete article by Id route: ${articleId}`);
  return res.status(204).end();
});

app.use('/articles', articlesRouter);

// ---------- MONGO JSON CRUD API (/mongo/api/articles) ----------
const api = express.Router();

// insertOne
api.post('/insertOne', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { title, ...rest } = req.body || {};
    if (typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: 'Field "title" is required' });
    const doc = { title: title.trim(), ...rest, createdAt: rest?.createdAt ? new Date(rest.createdAt) : new Date() };
    const r = await col.insertOne(doc);
    return res.json({ acknowledged: r.acknowledged, insertedId: r.insertedId });
  } catch (err) {
    next(err);
  }
});

// insertMany
api.post('/insertMany', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { docs } = req.body || {};
    if (!Array.isArray(docs) || !docs.length) return res.status(400).json({ error: 'Field "docs" must be a non-empty array' });
    const prepared = docs.map(d => ({
      ...d,
      title: (typeof d.title === 'string' ? d.title.trim() : d.title),
      createdAt: d?.createdAt ? new Date(d.createdAt) : new Date(),
    }));
    const r = await col.insertMany(prepared, { ordered: true });
    return res.json({ acknowledged: r.acknowledged, insertedCount: prepared.length, insertedIds: Object.values(r.insertedIds) });
  } catch (err) {
    next(err);
  }
});

// updateOne
api.patch('/updateOne', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { filter, update, options } = req.body || {};
    if (!filter || !update) return res.status(400).json({ error: 'Fields "filter" and "update" are required' });
    const normalized = normalizeFilterIds(filter);
    const r = await col.updateOne(normalized, update, options || {});
    return res.json({ acknowledged: r.acknowledged, matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedId: r.upsertedId ?? null });
  } catch (err) {
    next(err);
  }
});

// updateMany
api.patch('/updateMany', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { filter, update, options } = req.body || {};
    if (!filter || !update) return res.status(400).json({ error: 'Fields "filter" and "update" are required' });
    const normalized = normalizeFilterIds(filter);
    const r = await col.updateMany(normalized, update, options || {});
    return res.json({ acknowledged: r.acknowledged, matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedId: r.upsertedId ?? null });
  } catch (err) {
    next(err);
  }
});

// replaceOne
api.put('/replaceOne', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { filter, replacement, options } = req.body || {};
    if (!filter || !replacement) return res.status(400).json({ error: 'Fields "filter" and "replacement" are required' });
    assertNoOperators(replacement);
    const normalized = normalizeFilterIds(filter);
    const r = await col.replaceOne(normalized, replacement, options || {});
    return res.json({ acknowledged: r.acknowledged, matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedId: r.upsertedId ?? null });
  } catch (err) {
    next(err);
  }
});

// deleteOne
api.delete('/deleteOne', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { filter } = req.body || {};
    if (!filter) return res.status(400).json({ error: 'Field "filter" is required' });
    const normalized = normalizeFilterIds(filter);
    const r = await col.deleteOne(normalized);
    return res.json({ acknowledged: r.acknowledged, deletedCount: r.deletedCount });
  } catch (err) {
    next(err);
  }
});

// deleteMany
api.delete('/deleteMany', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { filter } = req.body || {};
    if (!filter) return res.status(400).json({ error: 'Field "filter" is required' });
    const normalized = normalizeFilterIds(filter);
    const r = await col.deleteMany(normalized);
    return res.json({ acknowledged: r.acknowledged, deletedCount: r.deletedCount });
  } catch (err) {
    next(err);
  }
});

// find + projection/sort/limit/skip
api.post('/find', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });
    const { filter = {}, projection, sort, limit = 50, skip = 0 } = req.body || {};
    const normalized = normalizeFilterIds(filter);
    const cursor = col.find(normalized, {
      projection: projection && Object.keys(projection).length ? projection : undefined,
      sort: sort && Object.keys(sort).length ? sort : undefined,
      limit: Number(limit) || 50,
      skip: Number(skip) || 0,
    });
    const items = await cursor.toArray();
    return res.json({ count: items.length, items });
  } catch (err) {
    next(err);
  }
});

// === NEW: КУРСОРИ — NDJSON стрім (зручно для великих обсягів) ===
// POST /mongo/api/articles/cursor-ndjson
// Тіло: { filter?, projection?, sort?, batchSize? }
// Відповідь: application/x-ndjson — по одному документу в рядку
api.post('/cursor-ndjson', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) {
      res.status(400).type('application/json; charset=utf-8');
      return res.end(JSON.stringify({ error: 'Mongo is not connected' }));
    }

    const {
      filter = {},
      projection,
      sort,
      batchSize = 200,
    } = req.body || {};

    const normalized = normalizeFilterIds(filter);
    const cursor = col
      .find(normalized, {
        projection: projection && Object.keys(projection).length ? projection : undefined,
        sort: sort && Object.keys(sort).length ? sort : undefined,
      })
      .batchSize(Number(batchSize) || 200);

    // NDJSON стрім
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');

    req.on('aborted', () => {
      try { cursor.close(); } catch {}
    });

    for await (const doc of cursor) {
      res.write(JSON.stringify(doc) + '\n');
    }
    return res.end();
  } catch (err) {
    next(err);
  }
});

// === NEW: КУРСОРИ — потокове формування JSON-масиву ===
// POST /mongo/api/articles/cursor-array
// Тіло: { filter?, projection?, sort?, batchSize?, limit? }
// Відповідь: application/json — єдиний валідний JSON-масив (стрімом)
api.post('/cursor-array', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });

    const {
      filter = {},
      projection,
      sort,
      batchSize = 200,
      limit, // опційно
    } = req.body || {};

    const normalized = normalizeFilterIds(filter);
    let cursor = col.find(normalized, {
      projection: projection && Object.keys(projection).length ? projection : undefined,
      sort: sort && Object.keys(sort).length ? sort : undefined,
    }).batchSize(Number(batchSize) || 200);

    if (limit) cursor = cursor.limit(Number(limit));

    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    let first = true;
    res.write('[');
    req.on('aborted', () => {
      try { cursor.close(); } catch {}
    });

    for await (const doc of cursor) {
      res.write(first ? JSON.stringify(doc) : ',' + JSON.stringify(doc));
      first = false;
    }
    res.write(']');
    return res.end();
  } catch (err) {
    next(err);
  }
});

// === NEW: АГРЕГАЦІЯ — базова статистика по статтях ===
// POST /mongo/api/articles/aggregate/stats
// Тіло: { match? } — опційний фільтр для $match
// Повертає: count, середня довжина title/body, кількість унікальних title
api.post('/aggregate/stats', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });

    const { match = {} } = req.body || {};
    const normalizedMatch = normalizeFilterIds(match);

    const pipeline = [
      Object.keys(normalizedMatch).length ? { $match: normalizedMatch } : { $match: {} },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          avgTitleLen: { $avg: { $strLenCP: { $ifNull: ['$title', ''] } } },
          avgBodyLen: { $avg: { $strLenCP: { $ifNull: ['$body', ''] } } },
          titles: { $addToSet: '$title' },
        }
      },
      {
        $project: {
          _id: 0,
          count: 1,
          avgTitleLen: { $round: ['$avgTitleLen', 2] },
          avgBodyLen: { $round: ['$avgBodyLen', 2] },
          uniqueTitleCount: { $size: '$titles' }
        }
      }
    ];

    const stats = await col.aggregate(pipeline, { allowDiskUse: true }).toArray();
    return res.json(stats[0] || { count: 0, avgTitleLen: 0, avgBodyLen: 0, uniqueTitleCount: 0 });
  } catch (err) {
    next(err);
  }
});

// === NEW: АГРЕГАЦІЯ — топ N повторюваних заголовків (frequency) ===
// POST /mongo/api/articles/aggregate/top-titles
// Тіло: { match?, limit? }
api.post('/aggregate/top-titles', async (req, res, next) => {
  try {
    const col = getCollection(MONGODB_COLLECTION);
    if (!col) return res.status(400).json({ error: 'Mongo is not connected' });

    const { match = {}, limit = 10 } = req.body || {};
    const normalizedMatch = normalizeFilterIds(match);

    const pipeline = [
      Object.keys(normalizedMatch).length ? { $match: normalizedMatch } : { $match: {} },
      { $group: { _id: '$title', freq: { $sum: 1 } } },
      { $sort: { freq: -1 } },
      { $limit: Number(limit) || 10 },
      { $project: { _id: 0, title: '$_id', freq: 1 } }
    ];

    const items = await col.aggregate(pipeline, { allowDiskUse: true }).toArray();
    return res.json({ total: items.length, items });
  } catch (err) {
    next(err);
  }
});

app.use('/mongo/api/articles', api);

// ---------- ГЛОБАЛЬНІ ОБРОБНИКИ ----------
app.use((req, res) => {
  res.status(404).send(wantsHtml(req) ? 'Not Found' : 'Not Found');
});

app.use((err, req, res, next) => {
  console.error(err?.stack || err);
  if (wantsHtml(req)) return res.status(500).send('Internal Server Error');
  return res.status(500).json({ error: 'Internal Server Error', details: err?.message || String(err) });
});

// ---------- СТВОРЕННЯ СЕРВЕРА ----------
const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const server = app.listen(PORT);

// Експорт для тестів
export { server, app };
