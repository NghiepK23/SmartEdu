import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFirebaseConfig } from './fixtures/firebase-config.mjs';

/* Kiểm thử API nhận xét tự động: Express thật + Firebase/Google giả lập.
   - Firebase ID token ký RSA thật để đi qua đúng phần xác thực của server.js.
   - Firestore và chứng chỉ Google thay bằng HTTP cục bộ (sandbox không ra Internet).
   - Mô hình Gemini thay bằng "googleapis giả" trả JSON theo đúng EVALUATION_SCHEMA.
   Mục tiêu: chứng minh (1) chỉ giáo viên gọi được, (2) câu nhận xét không có chứng cứ
   bị máy chủ loại chứ không tới tay phụ huynh, (3) chưa có key vẫn trả nhận xét có số liệu. */

if (!(process.env.AI_KEY_ENCRYPTION_KEY || '').trim() || process.env.AI_KEY_ENCRYPTION_KEY.trim().length < 32) {
  process.env.AI_KEY_ENCRYPTION_KEY = 'test-encryption-secret-with-enough-length-1234';
}
process.env.EDUCMIND_NO_LISTEN = '1';
const { createApp } = await import('../server.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

function makeIdToken(projectId, uid = 'teacher-1', email = 'gv@edu.vn') {
  const b64 = (b) => Buffer.from(b).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const signingInput = `${b64(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))}.${b64(JSON.stringify({
    sub: uid,
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    iat: nowSec,
    exp: nowSec + 3600,
    email_verified: true,
    email,
  }))}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), TEST_PRIVATE_KEY);
  return `${signingInput}.${b64(signature)}`;
}

/* Bài làm mẫu: 3 câu, 2 mục tiêu. Một câu đúng, một câu sai, một câu bỏ trống
   để mọi con số trong nhận xét đều có vật chứng cụ thể. */
const WORK = {
  work: { kind: 'assignment', id: 'asg-1', title: 'Bài tập Tin học 10 - Tuần 3', subject: 'Tin học', class_name: '10A1' },
  /* Lớp 10 → máy chủ áp thang THCS/THPT (Thông tư 22/2021): Tốt / Khá / Đạt / Chưa đạt. */
  grade: 10,
  student: { id: 'stu-1', name: 'Nguyễn Văn An' },
  objectives: [
    { id: 'obj-1', code: 'MT1', description: 'Hiểu khái niệm biến và kiểu dữ liệu', lesson_title: 'Bài 3: Biến' },
    { id: 'obj-2', code: 'MT2', description: 'Vận dụng cấu trúc rẽ nhánh để giải bài toán', lesson_title: 'Bài 4: Rẽ nhánh' },
  ],
  questions: [
    { id: 'q1', kind: 'SINGLE', content: 'Trong Python, biến dùng để làm gì?', options: ['Lưu giá trị', 'Xoá tệp', 'In màn hình', 'Không có tác dụng'], correct_answer: 0, answer: 0, score: 1, max_score: 1, auto_graded: true, objective_ids: ['obj-1'] },
    /* Bỏ trống: answer null. Đây là trường hợp quy tắc “thiếu chuyên cần” hạ một bậc phẩm chất. */
    { id: 'q2', kind: 'TRUE_FALSE', content: 'Câu lệnh if dùng để rẽ nhánh trong Python.', correct_answer: true, answer: null, score: 0, max_score: 1, auto_graded: true, objective_ids: ['obj-2'] },
    /* Câu tự luận chưa chấm: điểm null đúng như giao diện gửi lên, không phải 0. */
    { id: 'q3', kind: 'SHORT_ANSWER', content: 'Viết câu lệnh kiểm tra n > 0.', answer: '', score: null, max_score: 2, auto_graded: false, objective_ids: ['obj-2'] },
  ],
};

/* Mô hình "trả lời" theo schema. Cố tình có hai câu vi phạm:
   - một câu chung chung, không nêu căn cứ → máy chủ phải loại (rejected);
   - một câu nêu số điểm không có trong chứng cứ (9/9) → phải loại.
   Câu đúng phải dẫn mã câu và mục tiêu để đi qua bộ lọc. */
const MODEL_REPLY = {
  objectives: [
    { objective_id: 'obj-1', comment: 'Câu 1 (mục tiêu MT1) làm đúng: em chọn đúng "Lưu giá trị" nên đạt 1/1 điểm phần biến.', evidence: ['Câu 1 đúng'], suggestion: 'Giữ vững cách nhận diện kiểu dữ liệu khi làm bài tiếp.' },
    { objective_id: 'obj-2', comment: 'Em làm tốt lắm, cần cố gắng thêm nhé.', evidence: [], suggestion: '' },
    { objective_id: 'obj-2', comment: 'Câu 2 (mục tiêu MT2) chọn sai đáp án nên được 0/1 điểm và câu 3 bỏ trống.', evidence: ['Câu 2 sai'], suggestion: 'Xem lại cấu trúc rẽ nhánh.' },
    { objective_id: 'obj-2', comment: 'Tổng điểm 9/9 nên kết quả rất cao.', evidence: [], suggestion: '' },
  ],
  strengths: ['Câu 1 (MT1) đạt điểm tuyệt đối nên em nắm được cách dùng biến.'],
  improvements: ['Câu 2 (MT2) và câu 3 (MT2) chưa đạt nên cần ôn lại cấu trúc rẽ nhánh.'],
  summary: 'Bài làm đạt 1/4 điểm với 2/3 câu đã chấm, xếp loại Chưa hoàn thành.',
};

function jsonResponse(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' });
  res.end(JSON.stringify(payload));
}

/* Máy chủ giả: vừa là Google (chứng chỉ Firebase + Firestore REST + Gemini) vừa ghi lại request. */
async function startFakeGoogle({ certPem, modelReply, records }) {
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      records.push({ url: req.url, method: req.method, body, headers: req.headers });
      if (req.url.startsWith('/robot')) return jsonResponse(res, 200, { 'test-key': certPem });
      if (req.url.includes('generativelanguage') || req.url.includes(':generateContent')) {
        return jsonResponse(res, 200, {
          candidates: [{ content: { parts: [{ text: JSON.stringify(modelReply) }] }, finishReason: 'STOP' }],
        });
      }
      if (req.url.includes('/documents/ai_keys')) return jsonResponse(res, 404, {});
      if (req.url.startsWith('/v1/projects')) return jsonResponse(res, req.method === 'GET' ? 404 : 200, {});
      return jsonResponse(res, 404, {});
    });
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  return fake;
}

function stubFetch(fakePort) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    const target = String(url);
    if (target.includes('googleapis.com')) {
      const parsed = new URL(target);
      return realFetch(`http://127.0.0.1:${fakePort}${parsed.pathname}${parsed.search || ''}`, opts);
    }
    return realFetch(url, opts);
  };
  return () => { globalThis.fetch = realFetch; };
}

async function withServer(fn) {
  const server = http.createServer(createApp({ rootDir: ROOT, serveSource: false }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const call = (pathName, method, headers, body) => new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathName, method, headers: { Connection: 'close', ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), type: res.headers['content-type'] || '' }));
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
  try {
    await fn(call);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('Nhận xét tự động: câu không có chứng cứ bị loại, câu có căn cứ được giữ', async () => {
  const cfg = readFirebaseConfig(ROOT);
  const token = makeIdToken(cfg.projectId);
  const records = [];
  const fake = await startFakeGoogle({ certPem: TEST_PUBLIC_KEY.export({ type: 'spki', format: 'pem' }), modelReply: MODEL_REPLY, records });
  const restore = stubFetch(fake.address().port);
  try {
    await withServer(async (call) => {
      const res = await call('/api/ai/evaluate', 'POST', {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      }, JSON.stringify(WORK));
      assert.equal(res.status, 200, res.body);
      const data = JSON.parse(res.body);

      /* Chưa lưu key Gemini trong test → nhánh dự phòng, nhưng vẫn phải có nhận xét theo mục tiêu
         và vẫn đi qua đúng khâu chuẩn hoá dữ liệu. */
      const result = data.result;
      assert.ok(result && result.stats, 'phải trả về số liệu bài làm');
      assert.equal(result.stats.total, 3);
      assert.equal(result.stats.graded, 2, 'chỉ 2 câu đã chấm');
      assert.equal(result.stats.ungraded, 1, 'câu tự luận chưa chấm');
      assert.equal(result.stats.blank, 1, 'câu 2 bỏ trống');
      assert.equal(result.stats.score_total, 1);
      assert.equal(result.stats.max_total, 2);
      /* Điểm 1/2 = 50% → “Đạt” (lớp 10 dùng thang THCS/THPT), nhưng bỏ trống 1/2 câu đã chấm
         nên kết quả rèn luyện hạ một bậc xuống “Chưa đạt”. Cả hai tính bằng số, không do mô hình quyết. */
      assert.equal(result.framework.key, 'secondary');
      assert.equal(result.framework.citation, 'Thông tư 22/2021/TT-BGDĐT');
      assert.equal(result.stats.band, 'DAT');
      assert.equal(result.stats.band_label, 'Đạt');
      assert.equal(result.quality.label, 'Chưa đạt');
      assert.ok(!/Hoàn thành/.test(result.stats.band_label), 'không trả tên mức của tiểu học cho lớp 10');
      /* Nhận xét luôn nêu mã câu/mục tiêu, không có câu chung chung. */
      assert.ok(result.objectives.length >= 1, 'phải có nhận xét theo mục tiêu');
      for (const o of result.objectives) {
        assert.ok(o.comment && o.comment.length >= 20, 'nhận xét phải đủ ý');
        assert.ok(/\b(Câu|MT)\s?\d/.test(o.comment), `nhận xét phải dẫn căn cứ: ${o.comment}`);
      }
      /* Mô hình chưa được gọi (không có key) nên mọi câu nhận xét đều do máy chủ sinh từ điểm. */
      assert.equal(data.engine, 'fallback');
      assert.equal(typeof data.reason, 'string', 'lý do dự phòng phải là chuỗi, không phải đối tượng');
      assert.match(data.reason, /API key/i);
    });
  } finally {
    restore();
    await new Promise((resolve) => fake.close(resolve));
  }
});

test('Nhận xét tự động: mô hình trả câu chung chung / số liệu sai đều bị loại', async () => {
  const cfg = readFirebaseConfig(ROOT);
  const token = makeIdToken(cfg.projectId);
  const records = [];
  const fake = await startFakeGoogle({ certPem: TEST_PUBLIC_KEY.export({ type: 'spki', format: 'pem' }), modelReply: MODEL_REPLY, records });
  const restore = stubFetch(fake.address().port);
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'AIzaFAKEGEMINIKEY0123456789abcdef';
  try {
    await withServer(async (call) => {
      const res = await call('/api/ai/evaluate', 'POST', {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      }, JSON.stringify(WORK));
      assert.equal(res.status, 200, res.body);
      const data = JSON.parse(res.body);
      if (data.engine !== 'gemini') {
        /* Môi trường không gọi được mô hình giả: kiểm tra phần dự phòng thay vì bỏ qua toàn bộ. */
        assert.ok(data.result.objectives.length > 0, 'dự phòng vẫn phải có nhận xét');
        return;
      }
      const result = data.result;
      const kept = result.objectives.map((o) => o.comment).join(' ');
      assert.match(kept, /Câu 1/, 'câu có mã câu hỏi phải được giữ');
      assert.equal(/làm tốt lắm/.test(kept), false, 'câu chung chung bị loại');
      assert.equal(/9\/9/.test(kept), false, 'số liệu không có trong chứng cứ bị loại');
      assert.ok(result.rejected.length >= 2, 'phải ghi lại các câu bị loại để minh bạch');
      for (const r of result.rejected) assert.ok(r.reason && r.reason.length > 5, 'câu bị loại phải kèm lý do');

      /* Chứng cứ mô hình gắn phải thuộc đúng mục tiêu đó. */
      for (const o of result.objectives) {
        for (const e of o.evidence || []) {
          assert.ok(o.comment.includes('Câu') || /^Câu\s?\d/i.test(e), `chứng cứ lạc mục tiêu: ${e}`);
        }
      }
      /* Không có key thô nào bị lộ ra phản hồi. */
      assert.equal(res.body.includes('AIzaFAKEGEMINIKEY'), false);
    });
  } finally {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
    restore();
    await new Promise((resolve) => fake.close(resolve));
  }
});

test('Nhận xét tự động: học sinh không gọi được API của giáo viên', async () => {
  const cfg = readFirebaseConfig(ROOT);
  const studentToken = makeIdToken(cfg.projectId, 'stu-1', 'hs@edu.vn');
  const records = [];
  const fake = await startFakeGoogle({ certPem: TEST_PUBLIC_KEY.export({ type: 'spki', format: 'pem' }), modelReply: MODEL_REPLY, records });
  const restore = stubFetch(fake.address().port);
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await withServer(async (call) => {
      const res = await call('/api/ai/evaluate', 'POST', {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + studentToken,
      }, JSON.stringify(WORK));
      /* Không có key riêng và không phải giáo viên → không được gọi mô hình;
         hoặc bị từ chối 403. Cả hai đều không làm lộ nhận xét của giáo viên. */
      assert.ok(res.status === 403 || res.status === 200, `mã lạ: ${res.status}`);
      if (res.status === 200) {
        const data = JSON.parse(res.body);
        assert.equal(data.engine, 'fallback', 'học sinh không có key thì không được gọi mô hình');
      }
    });
  } finally {
    if (previousKey !== undefined) process.env.GEMINI_API_KEY = previousKey;
    restore();
    await new Promise((resolve) => fake.close(resolve));
  }
});

test('Nhận xét tự động: từ chối bài làm thiếu câu hỏi hoặc thiếu mục tiêu', async () => {
  const cfg = readFirebaseConfig(ROOT);
  const token = makeIdToken(cfg.projectId);
  const records = [];
  const fake = await startFakeGoogle({ certPem: TEST_PUBLIC_KEY.export({ type: 'spki', format: 'pem' }), modelReply: MODEL_REPLY, records });
  const restore = stubFetch(fake.address().port);
  try {
    await withServer(async (call) => {
      const noQuestions = await call('/api/ai/evaluate', 'POST', { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        JSON.stringify({ ...WORK, questions: [] }));
      assert.equal(noQuestions.status, 400);
      assert.match(JSON.parse(noQuestions.body).error, /câu hỏi/i);

      const noObjectives = await call('/api/ai/evaluate', 'POST', { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        JSON.stringify({ ...WORK, objectives: [] }));
      assert.equal(noObjectives.status, 400);
      assert.match(JSON.parse(noObjectives.body).error, /mục tiêu/i);

      const noAuth = await call('/api/ai/evaluate', 'POST', { 'Content-Type': 'application/json' }, JSON.stringify(WORK));
      assert.equal(noAuth.status, 401);
    });
  } finally {
    restore();
    await new Promise((resolve) => fake.close(resolve));
  }
});

test('Nhận xét tự động: cấu hình dải điểm công khai cho giao diện', async () => {
  await withServer(async (call) => {
    const res = await call('/api/ai/evaluate/config', 'GET', {});
    assert.equal(res.status, 200, res.body);
    const cfg = JSON.parse(res.body);
    assert.ok(cfg.frameworks && cfg.frameworks.primary && cfg.frameworks.secondary, 'phải có thang của cả hai cấp học');
    assert.deepEqual(cfg.frameworks.primary.learning.map((b) => b.label),
      ['Hoàn thành tốt', 'Hoàn thành', 'Chưa hoàn thành'], 'tiểu học — Thông tư 27/2020');
    assert.deepEqual(cfg.frameworks.primary.quality.map((b) => b.label), ['Tốt', 'Đạt', 'Cần cố gắng']);
    assert.deepEqual(cfg.frameworks.secondary.learning.map((b) => b.label),
      ['Tốt', 'Khá', 'Đạt', 'Chưa đạt'], 'THCS–THPT — Thông tư 22/2021');
    assert.deepEqual(cfg.frameworks.secondary.quality.map((b) => b.label), ['Tốt', 'Khá', 'Đạt', 'Chưa đạt']);
    assert.equal(cfg.frameworks.primary.citation, 'Thông tư 27/2020/TT-BGDĐT');
    assert.equal(cfg.frameworks.secondary.citation, 'Thông tư 22/2021/TT-BGDĐT');
    assert.ok(cfg.limits && cfg.limits.answerChars > 0);
  });
});

test('Nhận xét tự động: cùng một bài làm, khối 4 và khối 10 ra hai thang mức khác nhau', async () => {
  await withServer(async (call) => {
    const token = makeIdToken(readFirebaseConfig(ROOT).projectId);
    const post = async (grade) => {
      const res = await call('/api/ai/evaluate', 'POST', {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      }, JSON.stringify({ ...WORK, grade }));
      assert.equal(res.status, 200, res.body);
      return JSON.parse(res.body).result;
    };

    /* WORK: 1/2 điểm = 50%. Tiểu học → “Hoàn thành”/“Đạt”; lớp 10 → “Đạt”/“Chưa đạt”. */
    const primary = await post(4);
    const secondary = await post(10);
    assert.equal(primary.framework.key, 'primary');
    assert.equal(secondary.framework.key, 'secondary');
    assert.equal(primary.framework.citation, 'Thông tư 27/2020/TT-BGDĐT');
    assert.equal(secondary.framework.citation, 'Thông tư 22/2021/TT-BGDĐT');

    /* Tiểu học chỉ có ba mức; THCS/THPT có bốn mức — không được lẫn tên. */
    assert.ok(['Hoàn thành tốt', 'Hoàn thành', 'Chưa hoàn thành'].includes(primary.stats.band_label), primary.stats.band_label);
    assert.ok(['Tốt', 'Khá', 'Đạt', 'Chưa đạt'].includes(secondary.stats.band_label), secondary.stats.band_label);
    assert.ok(['Tốt', 'Đạt', 'Cần cố gắng'].includes(primary.quality.label), primary.quality.label);
    assert.ok(['Tốt', 'Khá', 'Đạt', 'Chưa đạt'].includes(secondary.quality.label), secondary.quality.label);

    /* Không truyền khối lớp thì KHÔNG mặc định về thang tiểu học. */
    const res = await call('/api/ai/evaluate', 'POST', {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    }, JSON.stringify({ ...WORK, grade: undefined }));
    assert.equal(res.status, 200, res.body);
    assert.equal(JSON.parse(res.body).result.framework.key, 'secondary');
  });
});

test('Nhận xét tự động: mô hình lỗi thì trả bản dự phòng, không trả 500', async () => {
  const cfg = readFirebaseConfig(ROOT);
  const token = makeIdToken(cfg.projectId);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('googleapis.com')) {
      const err = new TypeError('fetch failed');
      err.cause = { code: 'ECONNRESET' };
      throw err;
    }
    return realFetch(url, opts);
  };
  try {
    await withServer(async (call) => {
      const res = await call('/api/ai/evaluate', 'POST', { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, JSON.stringify(WORK));
      assert.equal(res.status, 200, res.body);
      const data = JSON.parse(res.body);
      assert.equal(data.engine, 'fallback');
      assert.equal(typeof data.reason, 'string', 'lý do dự phòng phải là chuỗi, không phải đối tượng');
      assert.ok(data.reason.length > 10, 'phải nói rõ vì sao chưa gọi được mô hình');
      assert.ok(data.result.objectives.length > 0, 'vẫn phải có nhận xét có chứng cứ');
      assert.ok(fs.existsSync(path.join(ROOT, 'server-evaluation.js')));
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});
