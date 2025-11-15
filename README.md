# Express + MongoDB Atlas: Курсори та Агрегації

Це оновлення розширює попередній сервер **Express** (із PUG/EJS, сесіями, Passport-логіном та MongoDB Atlas)
двома ключовими можливостями роботи з даними:
- **Курсори з потоковою віддачею** (NDJSON та стрімом валідного JSON-масиву) — для ефективної обробки великих колекцій.
- **Агрегаційні запити** — отримання статистики та зведених даних без завантаження всіх документів у памʼять.

> Порт сервера: **3000** (за замовчуванням).

---

## Зміст
- [Вимоги](#вимоги)
- [Встановлення](#встановлення)
- [ENV](#env)
- [Запуск](#запуск)
- [Структура проєкту](#структура-проєкту)
- [Що нового в цьому етапі](#що-нового-в-цьому-етапі)
- [Нові маршрути (курсор/агрегації)](#нові-маршрути-курсорагрегації)
  - [/mongo/api/articles/cursor-ndjson](#mongoapiarticlescursor-ndjson)
  - [/mongo/api/articles/cursor-array](#mongoapiarticlescursor-array)
  - [/mongo/api/articles/aggregate/stats](#mongoapiarticlesaggregatestats)
  - [/mongo/api/articles/aggregate/top-titles](#mongoapiarticlesaggregatetop-titles)
- [Приклади перевірки](#приклади-перевірки)
- [Нотатки продуктивності](#нотатки-продуктивності)
- [Відомі обмеження](#відомі-обмеження)

---

## Вимоги
- **Node.js 18+**
- Обліковий запис **MongoDB Atlas**, валідний URI кластера
- npm або yarn

## Встановлення
```bash
npm i
# якщо бракує окремих пакетів:
npm i express express-session pug ejs cookie-parser serve-favicon passport passport-local bcryptjs mongodb morgan
```

## ENV
Обовʼязково вкажіть параметри підʼєднання до Atlas (наприклад, у Windows CMD):
```bat
set PORT=3000
set SESSION_SECRET=dev-secret
set MONGODB_URI=mongodb+srv://<user>:<pass>@cluster0.xxxxx.mongodb.net/express_app
set MONGODB_DB=express_app
set MONGODB_COLLECTION=mongoarticles
```
> Колекція за замовчуванням: **mongoarticles**.

## Запуск
```bash
npm run dev
# або
node src/server.mjs
```

## Структура проєкту
```
src/
├─ server.mjs                  # головний сервер (Express)
├─ db/
│  └─ mongo.mjs                # модуль підключення до MongoDB + утиліти (normalizeFilterIds, assertNoOperators)
├─ views/
│  ├─ pug/                     # PUG-шаблони (users, main, 404)
│  └─ ejs/                     # EJS-шаблони (articles, 404)
└─ public/
   ├─ favicon.ico
   └─ css/styles.css
```

---

## Що нового в цьому етапі
1. **Стрім через курсор** для великих відповідей:
   - **NDJSON**: кожен документ — окремим JSON-рядком.
   - **Стрімований JSON-масив**: валідний масив, що збирається «на льоту» без `toArray()`.
2. **Агрегації**:
   - Базова статистика: кількість документів, середня довжина title/body, унікальність заголовків.
   - Топ N найчастіших заголовків.

---

## Нові маршрути (курсор/агрегації)

### `POST /mongo/api/articles/cursor-ndjson`
- **Призначення:** потокова віддача документів у форматі **NDJSON**.
- **Тіло запиту (JSON):**
  ```json
  {
    "filter": { },
    "projection": { "title": 1, "createdAt": 1 },
    "sort": { "createdAt": -1 },
    "batchSize": 500
  }
  ```
- **Відповідь:** `Content-Type: application/x-ndjson`  
  Кожен документ — окремим рядком JSON.

### `POST /mongo/api/articles/cursor-array`
- **Призначення:** віддати **валідний JSON-масив** (стрімом).
- **Тіло запиту (JSON):**
  ```json
  {
    "filter": { "title": { "$regex": "." } },
    "projection": { "title": 1 },
    "sort": { "createdAt": -1 },
    "batchSize": 200,
    "limit": 1000
  }
  ```
- **Відповідь:** `Content-Type: application/json`  
  Один масив `[...]`, сформований без попереднього завантаження всіх документів у памʼять.

### `POST /mongo/api/articles/aggregate/stats`
- **Призначення:** агрегована статистика по статтях.
- **Тіло запиту (JSON):**
  ```json
  { "match": { "title": { "$regex": "test", "$options": "i" } } }
  ```
- **Відповідь (JSON):**
  ```json
  {
    "count": 42,
    "avgTitleLen": 17.3,
    "avgBodyLen": 140.5,
    "uniqueTitleCount": 37
  }
  ```

### `POST /mongo/api/articles/aggregate/top-titles`
- **Призначення:** топ N найчастіших заголовків.
- **Тіло запиту (JSON):**
  ```json
  { "match": {}, "limit": 5 }
  ```
- **Відповідь (JSON):**
  ```json
  {
    "total": 5,
    "items": [
      { "title": "Hello", "freq": 10 },
      { "title": "News",  "freq": 7 }
    ]
  }
  ```

> **Примітка про `_id`:** усі фільтри перед виконанням проходять через `normalizeFilterIds()` з `src/db/mongo.mjs` — рядкові 24-hex `_id` автоматично конвертуються у `ObjectId` (включно з `$in`, `$nin`, `$all`).

---

## Приклади перевірки

### NDJSON курсор
```bash
curl -N -X POST http://localhost:3000/mongo/api/articles/cursor-ndjson \
  -H "Content-Type: application/json" \
  -d '{"filter": {}, "projection": {"title":1, "createdAt":1}, "sort":{"createdAt":-1}, "batchSize": 500}'
```

### Стрімований JSON-масив
```bash
curl -N -X POST http://localhost:3000/mongo/api/articles/cursor-array \
  -H "Content-Type: application/json" \
  -d '{"filter": {"title":{"$regex":"."}}, "projection":{"title":1}, "limit": 1000}'
```

### Агрегаційна статистика
```bash
curl -X POST http://localhost:3000/mongo/api/articles/aggregate/stats \
  -H "Content-Type: application/json" \
  -d '{"match": {"title": {"$regex": "test", "$options": "i"}}}'
```

### Топ заголовків
```bash
curl -X POST http://localhost:3000/mongo/api/articles/aggregate/top-titles \
  -H "Content-Type: application/json" \
  -d '{"limit": 5}'
```

---

## Нотатки продуктивності
- **Не використовуйте `toArray()`** для великих результатів — це ризик OOM.  
  Курсори зі стрімом (NDJSON/array) відправляють відповідь частинами.
- Для великих пайплайнів агрегації вмикається `allowDiskUse: true`.
- Налаштовуйте `batchSize` для балансування між I/O та памʼяттю.

## Відомі обмеження
- HTML-розділ сайту (Users/Articles) як і раніше працює, але нові курсорні та агрегаційні маршрути — **JSON-only**.
- Безпека JSON API за замовчуванням відкрита; за потреби загорніть у middleware на базі `req.isAuthenticated()` або додайте ролеву модель.

---

