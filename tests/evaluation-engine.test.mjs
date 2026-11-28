import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVAL_CFG,
  EVAL_FRAMEWORKS,
  composeEvaluation,
  evalBand,
  evalFramework,
  evalScore10,
  evidenceContext,
  qualityLabel,
  sanitizeEvaluation,
  scoreIssue,
  validateCommentText,
  workStats,
} from '../server-evaluation.js';

/* Kiểm thử trực tiếp lõi nhận xét (server-evaluation.js) — không cần Express hay mô hình.
   Đây là phần bảo đảm hai yêu cầu cốt lõi của giáo viên:
     (1) trạng thái / xếp loại tính BẰNG SỐ từ điểm từng câu, không do mô hình quyết;
     (2) mọi câu nhận xét phải dẫn chứng cứ, câu chung chung hoặc số liệu bịa bị loại. */

const Q = (over) => ({
  id: 'q', kind: 'SINGLE_CHOICE', content: 'Nội dung câu hỏi', options: ['A', 'B'],
  correct_answer: 0, answer: 0, score: 1, max_score: 1, auto_graded: true, objective_ids: [],
  ...over,
});

const OBJ1 = { id: 'o1', code: 'MT1', description: 'Hiểu khái niệm biến', lesson_title: 'Bài 3' };
const OBJ2 = { id: 'o2', code: 'MT2', description: 'Vận dụng cấu trúc rẽ nhánh', lesson_title: 'Bài 4' };

test('Tiểu học (TT 27/2020): học tập Hoàn thành tốt/Hoàn thành/Chưa hoàn thành', () => {
  const fw = EVAL_FRAMEWORKS.primary;
  assert.deepEqual(fw.learning.map((b) => b.label), ['Hoàn thành tốt', 'Hoàn thành', 'Chưa hoàn thành']);
  assert.deepEqual(fw.quality.map((b) => b.label), ['Tốt', 'Đạt', 'Cần cố gắng']);
  assert.equal(evalBand(1, fw).code, 'HTT');
  assert.equal(evalBand(0.85, fw).code, 'HTT', 'biên dưới của Hoàn thành tốt');
  assert.equal(evalBand(0.849, fw).code, 'HT');
  assert.equal(evalBand(0.5, fw).code, 'HT');
  assert.equal(evalBand(0.499, fw).code, 'CHT');
  assert.equal(evalBand(0, fw).code, 'CHT');
  assert.equal(evalBand(null, fw), null, 'không có điểm thì không xếp loại');
});

test('THCS–THPT (TT 22/2021): học tập Tốt/Khá/Đạt/Chưa đạt — KHÔNG dùng thang tiểu học', () => {
  const fw = EVAL_FRAMEWORKS.secondary;
  assert.deepEqual(fw.learning.map((b) => b.label), ['Tốt', 'Khá', 'Đạt', 'Chưa đạt']);
  assert.deepEqual(fw.quality.map((b) => b.label), ['Tốt', 'Khá', 'Đạt', 'Chưa đạt']);
  assert.equal(fw.citation, 'Thông tư 22/2021/TT-BGDĐT');
  assert.equal(evalBand(1, fw).label, 'Tốt');
  assert.equal(evalBand(0.85, fw).label, 'Tốt', 'biên dưới của mức Tốt');
  assert.equal(evalBand(0.849, fw).label, 'Khá');
  assert.equal(evalBand(0.65, fw).label, 'Khá', 'biên dưới của mức Khá');
  assert.equal(evalBand(0.649, fw).label, 'Đạt');
  assert.equal(evalBand(0.5, fw).label, 'Đạt');
  assert.equal(evalBand(0.499, fw).label, 'Chưa đạt');
  assert.equal(evalBand(0, fw).label, 'Chưa đạt');
  /* Tuyệt đối không được trả tên mức của tiểu học cho một lớp THCS/THPT. */
  for (const ratio of [1, 0.9, 0.65, 0.5, 0.2, 0]) {
    const label = evalBand(ratio, fw).label;
    assert.ok(!/Hoàn thành/.test(label), `lớp 6–12 không dùng “${label}”`);
  }
});

test('Cấp học suy từ khối lớp: 1–5 tiểu học, 6–12 THCS/THPT, mặc định THCS/THPT', () => {
  assert.equal(evalFramework(1).key, 'primary');
  assert.equal(evalFramework(5).key, 'primary');
  assert.equal(evalFramework(6).key, 'secondary');
  assert.equal(evalFramework(10).key, 'secondary');
  assert.equal(evalFramework(12).key, 'secondary');
  assert.equal(evalFramework(null).key, 'secondary', 'thiếu khối lớp thì không mặc định về tiểu học');
  assert.equal(evalFramework('').key, 'secondary');
  assert.equal(evalFramework(0).key, 'secondary');
  /* Thông tư 89/2026 chỉ sửa học bạ số, đề chung, kiểm tra trên máy tính, đánh giá lại —
     không đổi tên mức, nên thang của TT 27/2020 và TT 22/2021 vẫn giữ nguyên. */
  assert.equal(EVAL_FRAMEWORKS.primary.citation, 'Thông tư 27/2020/TT-BGDĐT');
  assert.equal(EVAL_FRAMEWORKS.secondary.citation, 'Thông tư 22/2021/TT-BGDĐT');
  assert.equal(EVAL_FRAMEWORKS.secondary.learning.length, 4, 'THCS–THPT có bốn mức');
  assert.equal(EVAL_FRAMEWORKS.primary.learning.length, 3, 'tiểu học có ba mức');
});

test('Quy ước điểm số: thang 10, tiểu học số nguyên, THCS–THPT một chữ số thập phân', () => {
  const primary = EVAL_FRAMEWORKS.primary;
  const secondary = EVAL_FRAMEWORKS.secondary;
  /* TT 27/2020 Điều 7d: thang điểm 10, không cho điểm thập phân, được chấm 0. */
  assert.deepEqual(primary.scoring, { min: 0, max: 10, decimals: 0, integer_only: true });
  /* TT 22/2021 Điều 5b: thang 10; số nguyên hoặc thập phân lấy đến chữ số thứ nhất. */
  assert.deepEqual(secondary.scoring, { min: 0, max: 10, decimals: 1, integer_only: false });

  /* Điểm 0–10 làm tròn đúng số chữ số thập phân của cấp học. */
  assert.equal(evalScore10(1, primary), 10);
  assert.equal(evalScore10(1, secondary), 10);
  assert.equal(evalScore10(0, primary), 0, 'được chấm 0 điểm — TT 27/2020 đã bỏ lệnh cấm điểm 0');
  assert.equal(evalScore10(1 / 3, primary), 3, 'tiểu học: 33% → 3 điểm, không có phần lẻ');
  assert.equal(evalScore10(1 / 3, secondary), 3.3, 'THCS–THPT: 33% → 3,3 điểm');
  assert.equal(evalScore10(5 / 6, secondary), 8.3, 'làm tròn đến một chữ số thập phân');
  assert.equal(evalScore10(0.955, secondary), 9.6, '0,955 → 9,6 (làm tròn)');
  assert.equal(evalScore10(0.84, primary), 8);
  assert.equal(evalScore10(null, secondary), null, 'chưa chấm thì không có điểm');
  /* Không bao giờ vượt 10 dù tỉ lệ vượt 1 (dữ liệu bẩn). */
  assert.equal(evalScore10(1.4, secondary), 10);
  assert.equal(evalScore10(-0.2, secondary), 0);

  /* Cảnh báo khi giáo viên chấm sai quy ước — không chặn, chỉ nêu để sửa. */
  assert.equal(scoreIssue(8, 10, secondary), '');
  assert.equal(scoreIssue(8.5, 10, secondary), '');
  assert.equal(scoreIssue(0, 10, secondary), '', 'điểm 0 hợp lệ');
  assert.match(scoreIssue(8.25, 10, secondary), /quá 1 chữ số thập phân/);
  assert.match(scoreIssue(8.5, 10, primary), /không cho điểm thập phân/);
  assert.equal(scoreIssue(null, 10, secondary), '', 'chưa chấm không báo lỗi');
});

test('workStats: chưa chấm không bị coi là 0 điểm', () => {
  const stats = workStats([
    Q({ id: 'a', score: 1, max_score: 1 }),
    Q({ id: 'b', score: null, max_score: 2 }),
  ]);
  assert.equal(stats.total, 2);
  assert.equal(stats.graded, 1, 'câu điểm null chưa chấm');
  assert.equal(stats.ungraded, 1);
  assert.equal(stats.score_total, 1);
  assert.equal(stats.max_total, 1, 'điểm tối đa chỉ tính câu đã chấm');
  assert.equal(stats.ratio, 1);
  assert.equal(stats.score10, 10);
  const empty = workStats([]);
  assert.equal(empty.ratio, null, 'không chia cho 0');
  assert.equal(empty.score10, null);
  assert.equal(empty.band, null);
});

test('Phẩm chất, năng lực: hạ một bậc khi bỏ trống nhiều câu', () => {
  /* Điểm 3/5 (60%) nhưng bỏ trống 2/5 câu (chuyên cần 60% — ngay ngưỡng, chưa bị hạ).
     Đổi thành bỏ trống 3/5 câu thì chuyên cần 40% < 60% → hạ một bậc. */
  const borderline = workStats([
    Q({ id: 'a', score: 1, answer: 0 }), Q({ id: 'b', score: 1, answer: 0 }), Q({ id: 'c', score: 1, answer: 0 }),
    Q({ id: 'd', score: 0, answer: null }), Q({ id: 'e', score: 0, answer: null }),
  ]);
  assert.equal(borderline.band, 'DAT', 'điểm số 3/5 = 60% → mức Đạt (TT 22/2021)');
  assert.equal(qualityLabel(borderline).code, 'Q_DAT', 'đúng ngưỡng 60% thì chưa hạ bậc');

  const un = workStats([
    Q({ id: 'a', score: 1, answer: 0 }), Q({ id: 'b', score: 1, answer: 0 }), Q({ id: 'c', score: 1, answer: 0 }),
    Q({ id: 'd', score: 0, answer: null }), Q({ id: 'e', score: 0, answer: null }),
    Q({ id: 'f', score: 0, answer: null }),
  ]);
  /* 3/6 điểm = 50% → mức kiến thức “Hoàn thành”; chuyên cần 3/6 = 50% < 60% → phẩm chất hạ xuống
     “Cần cố gắng”. Đây chính là quy tắc “điểm khá nhưng lười làm bài” mà giáo viên cần thấy. */
  assert.equal(un.completion, 0.5, 'chuyên cần dưới ngưỡng');
  assert.equal(un.band, 'DAT', 'điểm số vẫn ở mức Đạt');
  const q = qualityLabel(un);
  assert.equal(q.code, 'Q_CDAT', 'chuyên cần kém nên hạ một bậc');
  assert.equal(q.label, 'Chưa đạt');
  assert.match(q.reason, /bỏ trống/);

  const full = qualityLabel(workStats([Q({ id: 'a', score: 1, max_score: 1 })]));
  assert.equal(full.label, 'Tốt');
  /* Tiểu học dùng thang ba mức cho phẩm chất. */
  assert.equal(qualityLabel(workStats([Q({ id: 'a', score: 1 })]), EVAL_FRAMEWORKS.primary).label, 'Tốt');
  const primaryUn = qualityLabel(workStats([
    Q({ id: 'a', score: 1, answer: 0 }), Q({ id: 'b', score: 0, answer: null }),
  ]), EVAL_FRAMEWORKS.primary);
  assert.equal(primaryUn.label, 'Cần cố gắng', 'tiểu học: hạ bậc xuống Cần cố gắng, không phải Chưa đạt');
  const none = qualityLabel(workStats([Q({ id: 'a', score: null })]));
  assert.equal(none.code, 'NONE');
  assert.equal(none.label, 'Chưa có căn cứ');
});

test('validateCommentText: loại câu chung chung, câu thiếu căn cứ và số liệu bịa', () => {
  const questions = [
    Q({ id: 'q1', index: 0, score: 1, max_score: 1 }),
    Q({ id: 'q2', index: 1, score: 0, max_score: 2 }),
  ];
  const ctx = evidenceContext([OBJ1, OBJ2], questions, workStats(questions));

  // Không nhắc câu/mục tiêu nào → loại.
  const vague = validateCommentText('Em làm bài tốt lắm, cần cố gắng thêm trong thời gian tới nhé.', ctx);
  assert.equal(vague.ok, false);
  assert.match(vague.reason, /thiếu căn cứ|không dẫn chiếu/);

  // Quá ngắn → loại.
  assert.equal(validateCommentText('Tốt.', ctx).ok, false);

  // Có dẫn chiếu câu hỏi + số liệu thật → nhận.
  const good = validateCommentText('Câu 1 đạt 1/1 điểm nên em nắm được khái niệm cơ bản của bài.', ctx);
  assert.equal(good.ok, true, good.reason);

  // Số liệu không tồn tại trong bài làm → loại, và nêu rõ số nào.
  const invented = validateCommentText('Câu 1 đạt 1/1 điểm, tổng kết 9/9 điểm nên rất xuất sắc.', ctx);
  assert.equal(invented.ok, false);
  assert.match(invented.reason, /9\/9|không có trong bài/);

  // Phần trăm và số thứ tự không bị coi là số bịa.
  const withPercent = validateCommentText('Câu 2 chỉ đạt 0/2 điểm, tức 0% nên cần ôn lại phần rẽ nhánh.', ctx);
  assert.equal(withPercent.ok, true, withPercent.reason);
});

test('sanitizeEvaluation: giữ câu hợp lệ, ghi lại câu bị loại kèm lý do', () => {
  const questions = [
    Q({ id: 'q1', index: 0, score: 1, max_score: 1, objective_ids: ['o1'] }),
    Q({ id: 'q2', index: 1, score: 0, max_score: 2, answer: null, objective_ids: ['o2'] }),
  ];
  const out = sanitizeEvaluation({
    objectives: [
      { objective_id: 'o1', comment: 'Câu 1 (MT1) đạt 1/1 điểm nên em hiểu được khái niệm biến.', evidence: ['Câu 1 đúng'] },
      { objective_id: 'o2', comment: 'Em cần cố gắng nhiều hơn ở phần này trong thời gian tới nhé bạn.', evidence: [] },
      { objective_id: 'khong-ton-tai', comment: 'Câu 1 đạt 1/1 điểm nhưng mục tiêu này không thuộc bài.', evidence: [] },
    ],
    strengths: ['Câu 1 (MT1) làm đúng hoàn toàn nên nắm chắc khái niệm biến.'],
    improvements: ['Câu 2 (MT2) bỏ trống nên chưa có điểm phần rẽ nhánh.'],
    summary: 'Bài làm đạt 1/3 điểm với 1/2 câu đã chấm.',
  }, { objectives: [OBJ1, OBJ2], questions, stats: workStats(questions) });

  /* Câu mô hình viết cho o1 hợp lệ nên được giữ nguyên.
     o2: câu của mô hình bị loại, nhưng mục tiêu này CÓ căn cứ nên máy chủ điền câu dự phòng
     tính từ điểm — không bao giờ để trống một mục tiêu có chứng cứ, cũng không giữ câu chung chung. */
  const o1 = out.objectives.find((o) => o.objective_id === 'o1');
  assert.ok(o1, 'giữ nhận xét hợp lệ của mục tiêu o1');
  assert.equal(o1.comment, 'Câu 1 (MT1) đạt 1/1 điểm nên em hiểu được khái niệm biến.');
  const o2 = out.objectives.find((o) => o.objective_id === 'o2');
  assert.ok(o2, 'mục tiêu có căn cứ vẫn phải có nhận xét');
  assert.match(o2.comment, /MT2|Câu 2/, 'câu dự phòng phải dẫn căn cứ, không chung chung');
  assert.equal(/cần cố gắng nhiều hơn ở phần này/i.test(o2.comment), false, 'câu chung chung của mô hình không được giữ');
  assert.equal(out.objectives.some((o) => o.objective_id === 'khong-ton-tai'), false, 'mục tiêu không thuộc bài bị bỏ');
  assert.equal(out.rejected.length, 2, 'hai câu vi phạm được ghi lại');
  for (const r of out.rejected) assert.ok(r.reason && r.reason.length > 5, 'câu bị loại phải kèm lý do');
  assert.equal(JSON.stringify(out.objectives).includes('undefined'), false, 'không sinh chữ “undefined” trong nhận xét');

  /* Chứng cứ mô hình gắn phải thuộc đúng mục tiêu; nếu không thì lấy chứng cứ máy chủ dựng. */
  const foreign = sanitizeEvaluation({
    objectives: [{ objective_id: 'o1', comment: 'Câu 1 (MT1) đạt 1/1 điểm nên nắm được khái niệm.', evidence: ['Câu 2 sai'] }],
    strengths: [], improvements: [], summary: '',
  }, { objectives: [OBJ1], questions: [questions[0]], stats: workStats([questions[0]]) });
  assert.equal(foreign.objectives[0].evidence.some((e) => /Câu 2/.test(e)), false, 'chứng cứ lạc mục tiêu bị bỏ');
});

test('composeEvaluation: số liệu máy tính + mục tiêu chưa có câu ghi “chưa đủ căn cứ”', () => {
  const questions = [
    Q({ id: 'q1', index: 0, score: 1, max_score: 1, objective_ids: ['o1'] }),
    Q({ id: 'q2', index: 1, score: 0, max_score: 1, answer: null, objective_ids: ['o2'] }),
  ];
  const result = composeEvaluation({
    work: { kind: 'assignment', id: 'a1', title: 'Bài tập', subject: 'Tin học', class_name: '10A1' },
    student: { id: 's1', name: 'Nguyễn Văn An' },
    objectives: [OBJ1, OBJ2, { id: 'o3', code: 'MT3', description: 'Mục tiêu không có câu nào' }],
    questions,
    ai: { objectives: [], strengths: [], improvements: [], summary: '' },
  });

  assert.equal(result.stats.total, 2);
  assert.equal(result.stats.graded, 2);
  assert.equal(result.stats.score_total, 1);
  /* Lớp 10A1 là THCS/THPT: 1/2 điểm = 50% → mức Đạt, không phải “Hoàn thành” của tiểu học. */
  assert.equal(result.stats.band, 'DAT');
  assert.equal(result.stats.band_label, 'Đạt');
  assert.equal(result.framework.key, 'secondary');
  assert.equal(result.framework.citation, 'Thông tư 22/2021/TT-BGDĐT');
  assert.equal(result.framework.quality_title, 'Kết quả rèn luyện');
  /* Mô hình không trả gì → vẫn có câu dự phòng cho mục tiêu có căn cứ. */
  assert.ok(result.objectives.some((o) => o.objective_id === 'o1' && o.comment), 'mục tiêu có căn cứ phải có nhận xét');
  /* Mục tiêu o3 không có câu nào → ghi rõ chưa đủ căn cứ, không bịa. */
  const missing = result.no_evidence.find((o) => o.objective_id === 'o3');
  assert.ok(missing, 'mục tiêu không có câu được đưa vào no_evidence');
  assert.match(missing.comment, /Chưa đủ căn cứ/);
  assert.equal(missing.ratio, null);
  /* Mọi câu trong danh sách comments đều phải qua bộ lọc (dẫn chiếu câu/mục tiêu). */
  const ctx = evidenceContext([OBJ1, OBJ2], questions.map((q, i) => ({ ...q, index: i, code: 'Câu ' + (i + 1) })), result.stats);
  for (const c of result.comments) {
    const v = validateCommentText(c, ctx);
    assert.equal(v.ok, true, `câu lọt ra ngoài bộ lọc: ${c} — ${v.reason}`);
  }
});

test('composeEvaluation: mô hình bịa số liệu thì câu đó không xuất hiện trong kết quả', () => {
  const questions = [
    Q({ id: 'q1', index: 0, score: 0, max_score: 2, objective_ids: ['o1'] }),
  ];
  const result = composeEvaluation({
    work: { kind: 'assessment', id: 'e1', title: 'Kiểm tra 15 phút' },
    student: { id: 's1', name: 'An' },
    objectives: [OBJ1],
    questions,
    ai: {
      objectives: [{ objective_id: 'o1', comment: 'Câu 1 (MT1) đạt 7/8 điểm nên em rất xuất sắc.', evidence: [] }],
      strengths: [], improvements: [], summary: '',
    },
  });
  /* Câu bị loại vẫn được ghi lại trong `rejected` để giáo viên kiểm tra (minh bạch),
     nhưng KHÔNG được xuất hiện ở bất kỳ phần nào sẽ in ra cho phụ huynh/học sinh. */
  const visible = JSON.stringify({
    objectives: result.objectives.map((o) => o.comment),
    strengths: result.strengths,
    improvements: result.improvements,
    summary: result.summary,
    comments: result.comments,
  });
  assert.equal(/7\/8/.test(visible), false, 'số liệu bịa không được lọt vào câu nhận xét');
  assert.ok(result.rejected.some((r) => /7\/8/.test(r.text)), 'câu bị loại phải được ghi lại đầy đủ để kiểm tra');
  assert.equal(result.stats.score10, 0);
  assert.equal(result.stats.band, 'CDAT');
  assert.equal(result.stats.band_label, 'Chưa đạt', 'lớp 10 dùng mức “Chưa đạt”, không dùng “Chưa hoàn thành”');
});
