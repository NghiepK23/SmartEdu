import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVAL_CFG,
  composeEvaluation,
  evalBand,
  evidenceContext,
  qualityLabel,
  sanitizeEvaluation,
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

test('Dải xếp loại: ngưỡng công khai, đúng biên', () => {
  assert.deepEqual(EVAL_CFG.bands.map((b) => b.label), ['Hoàn thành tốt', 'Hoàn thành', 'Chưa hoàn thành']);
  assert.equal(evalBand(1).code, 'EXCELLENT');
  assert.equal(evalBand(0.85).code, 'EXCELLENT', 'biên dưới của Hoàn thành tốt');
  assert.equal(evalBand(0.849).code, 'PASS');
  assert.equal(evalBand(0.5).code, 'PASS');
  assert.equal(evalBand(0.499).code, 'BELOW');
  assert.equal(evalBand(0).code, 'BELOW');
  assert.equal(evalBand(null), null, 'không có điểm thì không xếp loại');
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
  assert.equal(borderline.band, 'PASS', 'điểm số 3/5 = Hoàn thành');
  assert.equal(qualityLabel(borderline).code, 'PASS', 'đúng ngưỡng 60% thì chưa hạ bậc');

  const un = workStats([
    Q({ id: 'a', score: 1, answer: 0 }), Q({ id: 'b', score: 1, answer: 0 }), Q({ id: 'c', score: 1, answer: 0 }),
    Q({ id: 'd', score: 0, answer: null }), Q({ id: 'e', score: 0, answer: null }),
    Q({ id: 'f', score: 0, answer: null }),
  ]);
  /* 3/6 điểm = 50% → mức kiến thức “Hoàn thành”; chuyên cần 3/6 = 50% < 60% → phẩm chất hạ xuống
     “Cần cố gắng”. Đây chính là quy tắc “điểm khá nhưng lười làm bài” mà giáo viên cần thấy. */
  assert.equal(un.completion, 0.5, 'chuyên cần dưới ngưỡng');
  assert.equal(un.band, 'PASS', 'điểm số vẫn ở mức Hoàn thành');
  const q = qualityLabel(un);
  assert.equal(q.code, 'BELOW', 'chuyên cần kém nên hạ một bậc');
  assert.equal(q.label, 'Cần cố gắng');
  assert.match(q.reason, /bỏ trống/);

  const full = qualityLabel(workStats([Q({ id: 'a', score: 1, max_score: 1 })]));
  assert.equal(full.label, 'Tốt');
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
  assert.equal(result.stats.band, 'PASS');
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
  assert.equal(result.stats.band, 'BELOW');
  assert.equal(result.stats.band_label, 'Chưa hoàn thành');
});
