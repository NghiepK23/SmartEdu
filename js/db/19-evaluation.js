/* EducMind · js/db/19-evaluation.js
   Nhận xét tự động bài làm (giáo viên) — màn hình “Nhận xét tự động”.

   Luồng:
     1. Giáo viên chọn bài tập / bài kiểm tra và học sinh.
     2. Giao diện dựng “chứng cứ” từ dữ liệu THẬT đã chấm: từng câu hỏi có điểm, đáp án đúng,
        câu trả lời của học sinh và các mục tiêu học tập mà câu hỏi đó gắn vào.
     3. Máy chủ (/api/ai/evaluate) tính trạng thái + xếp loại bằng số, gọi mô hình AI bằng
        API key cá nhân của giáo viên để viết lại các chứng cứ thành câu nhận xét, rồi lọc bỏ
        mọi câu không dẫn chiếu được căn cứ.
     4. Giáo viên xem từng căn cứ, sửa câu chữ nếu cần, chấp nhận hoặc tạo lại, sau đó lưu vào
        `work_evaluations` để mở lại không phải gọi mô hình và để bảng tổng hợp dùng lại.
   Bảng tổng hợp theo lớp in ra giống mẫu “NHẬN XÉT HỌC SINH · LỚP …”: STT, Họ và tên,
   Học tập, Phẩm chất – năng lực, Nhận xét (xem js/db/20-eval-board.js). */

/* Trạng thái tạm của màn hình (không lưu vào DB.dialog để giữ khi trang được vẽ lại). */
const DB_EVAL = {
  busy: false,        // đang gọi /api/ai/evaluate
  draft: null,        // kết quả nhận xét nháp: { result, engine, model, reason, key }
  edited: null,       // bản sửa của giáo viên: { objectives: {id: {comment, suggestion}}, summary, strengths, improvements }
  error: '',
  runner: null,       // { kind, workId, studentId, label }
  saved: {},          // ref_key -> bản ghi work_evaluations đã lưu trong phiên
  notes: {},          // ghi chú giáo viên khi lưu: ref_key -> text
};

const dbEvalRefKey = (kind, studentId) => `${kind || 'assignment'}|${studentId || ''}`;

/* Nhãn dạng bài làm. */
const dbEvalWorkKind = (kind) => (kind === 'assessment' ? 'Bài kiểm tra' : 'Bài tập');

/* Tên trạng thái của một câu dựa trên điểm (giống server-evaluation.js). */
function dbEvalQuestionStatus(score, max) {
  if (score == null) return { code: 'UNGRADED', label: 'Chưa chấm', tone: 'plain' };
  const v = Number(score), m = Number(max) || 0;
  if (m > 0 && v >= m) return { code: 'CORRECT', label: 'Đúng', tone: 'good' };
  if (v > 0) return { code: 'PARTIAL', label: 'Đúng một phần', tone: 'prog' };
  return { code: 'WRONG', label: 'Chưa đúng', tone: 'need' };
}

/* ===== Dựng chứng cứ từ dữ liệu thật =====
   Chỉ dùng câu hỏi thuộc bài làm đang xét, câu trả lời đã lưu và mục tiêu gắn với câu.
   Ghép câu hỏi với mục tiêu theo thứ tự ưu tiên:
     a) question_objectives (gắn riêng cho câu) → chính xác nhất;
     b) assignment_objectives / mục tiêu của bài kiểm tra (qua bài học) khi câu chưa được gắn. */
function dbEvalQuestionObjectives(q) {
  if (!q) return [];
  if (Array.isArray(q.objective_ids) && q.objective_ids.length) return q.objective_ids.filter(Boolean);
  const links = (DB.data && DB.data.qlinks) || [];
  return links.filter((x) => x.question_id === q.id).map((x) => x.objective_id).filter(Boolean);
}

/* Mục tiêu dự phòng của cả bài (dùng khi câu hỏi không gắn mục tiêu riêng). */
function dbEvalWorkObjectives(data, kind, work) {
  const objs = (data && data.objectives) || [];
  const objById = dbById(objs);
  const fromLinks = (data && data.links) || [];
  const linked = fromLinks.filter((x) => x.assignment_id === work.id).map((x) => x.objective_id);
  const direct = Array.isArray(work.objective_ids) ? work.objective_ids : [];
  let ids = [...new Set([...direct, ...linked])].filter((id) => objById[id]);
  /* Bài kiểm tra không lưu objective_ids ở đề: lấy mục tiêu của bài học được chọn. */
  if (!ids.length && kind === 'assessment' && work.lesson_id) {
    ids = objs.filter((o) => o.lesson_id === work.lesson_id).map((o) => o.id);
  }
  return ids.map((id) => objById[id]).filter(Boolean);
}

/* Danh sách câu hỏi đã chấm của một bài làm (bài tập hoặc bài kiểm tra) của một học sinh. */
function dbEvalCollectQuestions(data, kind, work, studentId) {
  const d = data || {};
  const out = [];
  if (kind === 'assessment') {
    const attempts = (d.attempts || []).filter((t) => t.assessment_id === work.id && t.student_id === studentId && t.status !== 'IN_PROGRESS');
    const attempt = attempts.slice().sort((a, b) => Number(b.total_score || 0) - Number(a.total_score || 0))[0];
    if (!attempt) return { questions: [], attempt: null, answers: [] };
    const answers = (d.answers || []).filter((a) => a.attempt_id === attempt.id);
    const answerByQ = dbById(answers.map((x) => ({ ...x, id: x.question_id })));
    const aq = (d.aq || []).filter((x) => x.assessment_id === work.id)
      .slice().sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0));
    const qById = dbById(d.questions || []);
    for (const link of aq) {
      const q = qById[link.question_id];
      if (!q) continue;
      const ans = answerByQ[q.id];
      out.push({
        id: q.id, kind: q.kind, content: q.content, options: q.options ?? null,
        correct_answer: q.correct_answer ?? null, max_score: Number(link.weight || 0),
        score: ans && ans.score != null ? Number(ans.score) : null,
        answer: ans ? ans.answer_content : null,
        auto_graded: DB_QAUTO.includes(q.kind),
        objective_ids: dbEvalQuestionObjectives(q),
      });
    }
    return { questions: out, attempt, answers };
  }
  const sub = (d.submissions || []).find((s) => s.assignment_id === work.id && s.student_id === studentId) || null;
  if (!sub) return { questions: [], submission: null, answers: [] };
  const answers = (d.assignmentAnswers || []).filter((a) => a.submission_id === sub.id);
  const answerByQ = dbById(answers.map((x) => ({ ...x, id: x.question_id })));
  /* listAssignmentQuestionDetails đã trả đúng các câu của bài này nên không lọc lại:
     dữ liệu đó không có assignment_id, lọc nhầm sẽ làm rỗng toàn bộ danh sách câu. */
  const links = ((d.assignmentQuestions && d.assignmentQuestions.length) ? d.assignmentQuestions : (d.assignmentQuestionDetails || []))
    .filter((x) => !x.assignment_id || x.assignment_id === work.id)
    .slice().sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0));
  const qById = dbById(d.assignmentQuestionDetails || d.questions || []);
  for (const link of links) {
    const q = qById[link.question_id];
    if (!q) continue;
    const ans = answerByQ[q.id];
    out.push({
      id: q.id, kind: q.kind, content: q.content, options: q.options ?? null,
      correct_answer: q.correct_answer ?? null, max_score: Number(link.weight || 0),
      score: ans && ans.score != null ? Number(ans.score) : null,
      answer: ans ? ans.answer_content : null,
      auto_graded: DB_QAUTO.includes(q.kind),
      objective_ids: dbEvalQuestionObjectives(q),
    });
  }
  return { questions: out, submission: sub, answers };
}

/* Câu hỏi nào chưa gắn mục tiêu riêng thì nhận mục tiêu của cả bài để không mất căn cứ. */
function dbEvalApplyFallbackObjectives(questions, workObjectives) {
  const fallback = (workObjectives || []).map((o) => o.id);
  if (!fallback.length) return questions;
  return questions.map((q) => (q.objective_ids && q.objective_ids.length ? q : { ...q, objective_ids: fallback.slice(0, 20) }));
}

/* Đóng gói dữ liệu gửi máy chủ. Chỉ gửi phần cần thiết, đúng định dạng normalizeEvaluationInput. */
function dbEvalPayload(kind, work, studentId, studentName, questions, objectives) {
  return {
    work: {
      kind: kind === 'assessment' ? 'assessment' : 'assignment',
      id: work.id,
      title: work.title || '',
      subject: (DB.course && DB.course.title) || '',
      class_name: (dbClass() || {}).name || '',
    },
    student: { id: studentId || '', name: studentName || '' },
    /* Khối lớp quyết định thang mức đánh giá: 1–5 dùng thang tiểu học (TT 27/2020),
       6–12 dùng thang THCS/THPT (TT 22/2021). */
    grade: Number((dbClass() || {}).grade) || null,
    objectives: (objectives || []).map((o) => ({
      id: o.id, code: o.code || '', description: o.description || '',
      lesson_title: (dbById((DB.data && DB.data.lessons) || [])[o.lesson_id] || {}).title || '',
    })),
    questions: (questions || []).map((q) => ({
      id: q.id, kind: q.kind, content: q.content, options: q.options ?? null,
      correct_answer: q.correct_answer ?? null, answer: q.answer ?? null,
      score: q.score, max_score: q.max_score, auto_graded: !!q.auto_graded,
      objective_ids: q.objective_ids || [],
    })),
  };
}

/* Chuẩn bị một lượt nhận xét: trả object dùng lại cho cả gọi máy chủ và vẽ chứng cứ. */
function dbEvalPrepare(kind, work, studentId, data) {
  const d = data || DB.data || {};
  const profiles = d.profiles || {};
  const student = profiles[studentId] || (DB.me && DB.me.id === studentId ? DB.me : {});
  const studentName = student.full_name || student.email || 'Học sinh';
  const collected = dbEvalCollectQuestions(d, kind, work, studentId);
  const workObjectives = dbEvalWorkObjectives(d, kind, work);
  const questions = dbEvalApplyFallbackObjectives(collected.questions, workObjectives);
  /* Chỉ giữ mục tiêu thật sự có câu hỏi trong bài làm. */
  const usedIds = new Set(questions.flatMap((q) => q.objective_ids || []));
  const objectives = workObjectives.filter((o) => usedIds.has(o.id));
  return {
    kind, work, studentId, studentName, questions, objectives,
    submission: collected.submission || null,
    attempt: collected.attempt || null,
    payload: dbEvalPayload(kind, work, studentId, studentName, questions, objectives),
  };
}

/* Tìm bài làm + học sinh theo tham số tuyến đường. */
function dbEvalResolveTarget(data, kind, workId) {
  const d = data || {};
  const list = kind === 'assessment' ? (d.assessments || []) : (d.assignments || []);
  const work = list.find((x) => x.id === workId) || null;
  return work;
}

/* Tất cả học sinh của lớp (chỉ giáo viên tải được hồ sơ). */
/* Học sinh của lớp kèm mã hiển thị “HS1001”, “HS1002”… đúng mẫu bảng trong ảnh:
   tiền tố “HS1” + số thứ tự ba chữ số theo danh sách lớp đã sắp theo tên.
   Mã này chỉ để đối chiếu trên bảng giấy, không dùng làm khóa dữ liệu. */
function dbEvalStudents(data) {
  const d = data || {};
  return (d.members || []).map((m) => ({
    id: m.student_id,
    name: (d.profiles || {})[m.student_id] && (d.profiles[m.student_id].full_name || d.profiles[m.student_id].email)
      ? (d.profiles[m.student_id].full_name || d.profiles[m.student_id].email)
      : '—',
  })).sort((a, b) => a.name.localeCompare(b.name, 'vi'))
    .map((s, i) => ({ ...s, code: 'HS1' + String(i + 1).padStart(3, '0') }));
}

/* Có bài làm để nhận xét chưa (đã nộp / có điểm). */
function dbEvalHasWork(kind, work, studentId, data) {
  const d = data || DB.data || {};
  if (kind === 'assessment') {
    return (d.attempts || []).some((t) => t.assessment_id === work.id && t.student_id === studentId && t.status !== 'IN_PROGRESS');
  }
  return (d.submissions || []).some((s) => s.assignment_id === work.id && s.student_id === studentId);
}

/* ===== Gọi máy chủ ===== */
async function dbEvalRun(prep) {
  const { data, error } = await EducMindDB.evaluateWork(prep.payload);
  if (error) throw new Error(dbAiKeyErrorText(error, 'Không tạo được nhận xét tự động.'));
  return data;
}

/* Bản nháp đang sửa: ghép kết quả máy chủ với phần giáo viên đã sửa. */
function dbEvalDraftResult() {
  const draft = DB_EVAL.draft;
  if (!draft || !draft.result) return null;
  const edited = DB_EVAL.edited || {};
  const result = draft.result;
  const objEdits = edited.objectives || {};
  const objectives = (result.objectives || []).map((o) => (objEdits[o.objective_id]
    ? { ...o, comment: objEdits[o.objective_id].comment ?? o.comment, suggestion: objEdits[o.objective_id].suggestion ?? o.suggestion, edited: true }
    : o));
  return {
    ...result,
    objectives,
    summary: edited.summary == null ? result.summary : edited.summary,
    strengths: Array.isArray(edited.strengths) ? edited.strengths : result.strengths,
    improvements: Array.isArray(edited.improvements) ? edited.improvements : result.improvements,
  };
}

/* Câu nhận xét hiển thị ở bảng tổng hợp: nối các câu đã duyệt, bỏ câu rỗng. */
/* Câu nhận xét của MỘT học sinh trong bảng lớp: đúng 1–4 câu, câu nào cũng đã qua bộ lọc
   chứng cứ ở máy chủ. Ưu tiên câu theo mục tiêu (bám câu hỏi cụ thể), rồi tới điểm mạnh,
   điểm cần cải thiện và cuối cùng là tóm tắt. Không ghép trùng câu, không cắt giữa câu. */
function dbEvalCommentText(result) {
  if (!result) return '';
  const parts = [];
  for (const o of result.objectives || []) if (o.comment && o.comment.trim()) parts.push(o.comment.trim());
  for (const s of result.strengths || []) if (s && s.trim()) parts.push(s.trim());
  for (const s of result.improvements || []) if (s && s.trim()) parts.push(s.trim());
  if (result.summary && result.summary.trim()) parts.push(result.summary.trim());
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    for (const sentence of part.split(/(?<=[.!?])\s+/)) {
      const text = sentence.trim();
      const key = text.toLowerCase().replace(/\s+/g, ' ');
      if (!text || seen.has(key)) continue;
      seen.add(key);
      out.push(text);
      if (out.length >= 4) return out.join(' ');
    }
  }
  return out.join(' ');
}

/* Lưu bản nhận xét đã duyệt. */
async function dbEvalSave(prep, result, meta) {
  const refType = prep.kind === 'assessment' ? 'assessment_attempt' : 'assignment_submission';
  const refId = prep.kind === 'assessment'
    ? (prep.attempt ? prep.attempt.id : '')
    : (prep.submission ? prep.submission.id : '');
  if (!refId) throw new Error('Chưa có bài nộp/lượt làm để gắn nhận xét.');
  const row = {
    id: refId,
    class_id: DB.classId,
    teacher_id: (DB.me && DB.me.id) || '',
    ref_type: refType,
    ref_id: refId,
    student_id: prep.studentId,
    work_id: prep.work.id,
    work_title: prep.work.title || '',
    engine: (meta && meta.engine) || 'gemini',
    model: (meta && meta.model) || '',
    result,
    approved: true,
    edited: !!(meta && meta.edited),
  };
  await dbCall(EducMindDB.saveWorkEvaluation(row));
  DB_EVAL.saved[dbEvalRefKey(prep.kind, prep.studentId)] = row;
  return row;
}

/* ===== Trang “Nhận xét tự động” ===== */
DB_PAGES.eval_auto = {
  title: 'Nhận xét tự động',
  sub: 'AI viết nhận xét từ đúng câu trả lời và điểm đã chấm; mỗi câu đều dẫn chứng cứ, câu chung chung bị loại.',
  async load() {
    if (!DB.classId) return {};
    const content = await dbLoadContent();
    const [assignments, assessments] = DB.course
      ? await Promise.all([dbCall(EducMindDB.listAssignments(DB.course.id)), dbCall(EducMindDB.listAssessments(DB.course.id))])
      : [[], []];
    const ids = assignments.map((a) => a.id);
    /* assignmentQuestions là tài liệu liên kết (câu nào thuộc bài nào, thứ tự, trọng số điểm) —
       thiếu nó thì không dựng được chứng cứ. assignmentQuestionDetails là nội dung câu hỏi. */
    const [links, submissions, assessmentLinks, attempts, roster, questions, assignmentQuestions, assignmentQuestionDetails] = await Promise.all([
      dbCallIn(EducMindDB.listAssignmentObjectives, ids),
      dbCallIn(EducMindDB.listSubmissions, ids),
      dbCallIn(EducMindDB.listAssessmentQuestions, assessments.map((e) => e.id)),
      dbCallIn(EducMindDB.listAttempts, assessments.map((e) => e.id)),
      dbIsTeacher() ? dbLoadRoster() : { members: [], profiles: {} },
      DB.course ? dbCall(EducMindDB.listQuestions(DB.course.id)) : [],
      dbCallIn(EducMindDB.listAssignmentQuestions, ids),
      DB.course ? dbCall(EducMindDB.listAssignmentQuestionDetails(DB.course.id)) : [],
    ]);
    const qIds = (questions || []).map((q) => q.id);
    const allQlinks = qIds.length ? await dbCallIn(EducMindDB.listQuestionObjectives, qIds) : [];
    const aq = [...assessmentLinks];
    const answers = assessments.length
      ? await dbCallIn(EducMindDB.listAnswers, (attempts || []).filter((t) => t.status !== 'IN_PROGRESS').map((t) => t.id))
      : [];
    const assignmentAnswers = submissions.length ? await dbCallIn(EducMindDB.listAssignmentAnswers, submissions.map((s) => s.id)) : [];
    const answersByRef = (answers || []).concat(assignmentAnswers || []);
    const workIds = [...new Set([...(attempts || []).map((a) => a.assessment_id), ...(submissions || []).map((s) => s.assignment_id)])];
    const saved = workIds.length
      ? await dbCallIn(EducMindDB.listWorkEvaluations, workIds).catch(() => [])
      : [];
    return {
      ...content, assignments, assessments, links, submissions, attempts, aq, questions, qlinks: allQlinks,
      assignmentQuestions: assignmentQuestions || [], assignmentQuestionDetails,
      assignmentAnswers: assignmentAnswers || [], answers: answers || [],
      answersByRef, saved, ...roster,
    };
  },
  view(d) {
    if (!dbIsTeacher()) return `<section class="panel">${dbEmpty('Chỉ giáo viên mới dùng được chức năng nhận xét tự động.')}</section>`;
    if (!DB.classId) return `<section class="panel">${dbEmpty('Hãy chọn một lớp trước.')}</section>`;
    return dbEvalPageView(d);
  },
};

/* ===== Giao diện ===== */
function dbEvalPageView(d) {
  const kind = DB.arg.kind === 'assessment' ? 'assessment' : 'assignment';
  const works = kind === 'assessment' ? d.assessments : d.assignments;
  const students = dbEvalStudents(d);
  const work = dbEvalResolveTarget(d, kind, DB.arg.id);
  const studentId = DB.arg.student || '';
  const intro = `<section class="panel db-eval-help">
    <div class="row between"><div><h2>Nhận xét dựa trên chứng cứ</h2>
      <p class="lead">Mỗi mục tiêu học tập là một tiêu chí. AI chỉ diễn đạt lại những gì đã có trong bài chấm:
      câu trả lời, đáp án đúng, điểm từng câu. Câu không dẫn chiếu được căn cứ sẽ bị loại bỏ trước khi giáo viên duyệt.</p></div>
      ${dbBtn(ic('grade', 15) + 'Bảng nhận xét theo lớp', 'go', { page: 'eval' }, 'light')}</div>
    <ul class="db-eval-rules">
      <li>${ic('target', 15)} Mục tiêu không có câu hỏi nào trong bài làm sẽ ghi “chưa đủ căn cứ”, không nhận xét suông.</li>
      <li>${ic('check', 15)} Mức đánh giá tính bằng điểm từng câu, không do mô hình tự quyết. Tên mức theo đúng cấp học: <b>tiểu học</b> dùng <b>Hoàn thành tốt / Hoàn thành / Chưa hoàn thành</b> (Thông tư 27/2020); <b>THCS–THPT</b> dùng <b>Tốt / Khá / Đạt / Chưa đạt</b> (Thông tư 22/2021, sửa đổi bởi Thông tư 89/2026).</li>
      <li>${ic('lock', 15)} Nhận xét gọi bằng API key Gemini trong Tài khoản của bạn; key được mã hoá ở máy chủ.</li>
    </ul>
  </section>`;
  const picker = `<section class="panel" aria-labelledby="db-h-evp">
    <h2 id="db-h-evp">Chọn bài làm cần nhận xét</h2>
    <p class="lead">Chọn bài rồi chọn học sinh. Chỉ học sinh đã nộp bài mới có dữ liệu để nhận xét.</p>
    <div class="db-eval-picker">
      ${dbField('Loại bài', 'db-ev-kind', `<select id="db-ev-kind" data-change="evalSwitchKind">${['assignment', 'assessment'].map((k) => `<option value="${k}" ${k === kind ? 'selected' : ''}>${dbEvalWorkKind(k)}</option>`).join('')}</select>`)}
      ${dbField(dbEvalWorkKind(kind), 'db-ev-work', `<select id="db-ev-work" name="work" data-change="evalSwitchWork">${works.length ? `<option value="">— Chọn ${dbEvalWorkKind(kind).toLowerCase()} —</option>${works.map((w) => `<option value="${h(w.id)}" ${w.id === (work && work.id) ? 'selected' : ''}>${h(w.title)}</option>`).join('')}` : '<option value="">Chưa có bài nào</option>'}</select>`, works.length ? 'Nên chọn bài đã chấm ít nhất một câu để có chứng cứ.' : 'Hãy tạo bài tập hoặc bài kiểm tra trước.')}
      ${dbField('Học sinh', 'db-ev-student', `<select id="db-ev-student" name="student" data-change="evalSwitchStudent">${students.length ? `<option value="">— Chọn học sinh —</option>${students.map((s) => {
        const has = work ? dbEvalHasWork(kind, work, s.id, d) : false;
        return `<option value="${h(s.id)}" ${s.id === studentId ? 'selected' : ''} ${has ? '' : 'disabled'}>${h(s.name)}${has ? '' : ' · chưa nộp'}</option>`;
      }).join('')}` : '<option value="">Lớp chưa có học sinh</option>'}</select>`)}
      <div class="row db-form-actions"><button type="button" class="btn light" data-act="evalApply">Mở bài làm</button></div>
    </div>
  </section>`;
  if (!work || !studentId) {
    return `${intro}${picker}${dbEvalRecentList(d, kind, works)}`;
  }
  const prep = dbEvalPrepare(kind, work, studentId, d);
  const refId = kind === 'assessment' ? (prep.attempt && prep.attempt.id) : (prep.submission && prep.submission.id);
  if (!refId) {
    return `${intro}${picker}<section class="panel">${dbEmpty('Học sinh này chưa có bài làm đã nộp cho ' + dbEvalWorkKind(kind).toLowerCase() + ' đã chọn.')}</section>`;
  }
  /* Bản đã lưu trong lớp: hiển thị lựa chọn mở lại. */
  const savedEval = (d.saved || []).find((x) => x.ref_id === refId) || DB_EVAL.saved[dbEvalRefKey(kind, studentId)] || null;
  const draft = DB_EVAL.draft && DB_EVAL.runner
    && DB_EVAL.runner.kind === kind && DB_EVAL.runner.workId === work.id && DB_EVAL.runner.studentId === studentId
    ? dbEvalDraftResult()
    : null;
  const buttons = `<div class="db-eval-actions">
    ${dbBtn(ic('spark', 16) + (draft ? ' Tạo lại bằng AI' : ' Nhận xét bằng AI'), 'evalRun', { kind, id: work.id, student: studentId }, '')}
    ${savedEval ? dbBtn(ic('history', 15) + ' Mở nhận xét đã lưu', 'evalLoadSaved', { kind, id: work.id, student: studentId, ref: refId }, 'light') : ''}
    ${draft ? dbBtn(ic('save', 15) + ' Lưu bản đã duyệt', 'evalSave', { kind, id: work.id, student: studentId }, 'light') : ''}
    ${draft ? dbBtn('Bỏ bản nháp', 'evalDiscard', {}, 'light danger-soft') : ''}
  </div>`;
  return `${intro}${picker}
  <section class="panel db-eval-head" aria-labelledby="db-h-evhead">
    <div class="row between">
      <div><span class="db-eval-kicker">${h(dbEvalWorkKind(kind).toUpperCase())}</span>
        <h2 id="db-h-evhead">${h(work.title)} · ${h(prep.studentName)}</h2>
        <p class="lead">${h((DB.course && DB.course.title) || '')} · ${prep.questions.filter((q) => q.score != null).length}/${prep.questions.length} câu đã chấm · ${prep.objectives.length} mục tiêu có căn cứ</p></div>
      ${buttons}
    </div>
    ${DB_EVAL.error ? `<div class="notice is-error" role="alert">${ic('alert', 16)}<div>${h(DB_EVAL.error)}</div></div>` : ''}
    ${DB_EVAL.busy ? `<div class="db-eval-busy" role="status">${ic('spark', 16)}<span>Đang gửi chứng cứ và chờ mô hình viết nhận xét…</span></div>` : ''}
    ${draft ? '' : (savedEval ? `<p class="muted">Đã có bản nhận xét lưu ngày ${h(dbDateTime(savedEval.approved_at || savedEval.created_at))}. Bấm “Mở nhận xét đã lưu” để xem, hoặc tạo bản mới.</p>` : '')}
  </section>
  ${dbEvalEvidenceTable(prep)}
  ${draft ? dbEvalDraftView(draft, prep) : (savedEval ? dbEvalSavedView(savedEval, prep) : dbEvalEmptyDraft(prep))}`;
}

/* Bảng chứng cứ: mỗi câu một dòng, đây là căn cứ mà AI bắt buộc phải dẫn chiếu. */
function dbEvalEvidenceTable(prep) {
  const byObj = dbGroup(prep.objectives || [], 'id');
  const rows = prep.questions.map((q, i) => {
    const st = dbEvalQuestionStatus(q.score, q.max_score);
    const objs = (q.objective_ids || []).map((id) => (byObj[id] || [])[0]).filter(Boolean);
    const answer = dbAnswerText({ kind: q.kind, options: q.options, correct_answer: q.correct_answer }, q.answer);
    const key = dbAnswerKeyText({ kind: q.kind, options: q.options, correct_answer: q.correct_answer });
    return `<tr>
      <td class="db-eval-num">${i + 1}</td>
      <th scope="row"><div class="db-qtext">${h(q.content)}</div>
        <div class="muted">${h(DB_QKIND[q.kind] || q.kind)}${objs.length ? ' · ' + objs.map((o) => `<span class="db-code">${h(o.code)}</span>`).join(' ') : ' · <span class="db-eval-warn">chưa gắn mục tiêu</span>'}</div></th>
      <td>${answer ? h(answer) : '<span class="muted">Bỏ trống</span>'}</td>
      <td>${key ? h(key) : '<span class="muted">Giáo viên chấm tay</span>'}</td>
      <td>${q.score == null ? '<span class="muted">—</span>' : `<b>${dbNum(q.score)}</b>/${dbNum(q.max_score)}`}</td>
      <td>${dbPill(st.label, st.tone)}</td>
    </tr>`;
  });
  return `<section class="panel" aria-labelledby="db-h-evq">
    <div class="row between"><div><h2 id="db-h-evq">Chứng cứ gửi cho AI</h2>
      <p class="lead">Đây là toàn bộ dữ liệu mô hình được xem. Không có mục tiêu nào thì không có câu nhận xét nào cho mục tiêu đó.</p></div></div>
    ${rows.length ? dbTable(['#', 'Câu hỏi · mục tiêu', 'Học sinh trả lời', 'Đáp án', 'Điểm', 'Kết quả'], rows, 'Chứng cứ bài làm') : dbEmpty('Bài làm chưa có câu hỏi nào.')}
    ${dbEvalObjectiveCoverage(prep)}
  </section>`;
}

/* Tóm tắt độ phủ chứng cứ theo mục tiêu (mục tiêu không có câu → không nhận xét). */
function dbEvalObjectiveCoverage(prep) {
  if (!prep.objectives.length) return '';
  const rows = prep.objectives.map((o) => {
    const qs = prep.questions.filter((q) => (q.objective_ids || []).includes(o.id));
    const graded = qs.filter((q) => q.score != null);
    const max = graded.reduce((s, q) => s + Number(q.max_score || 0), 0);
    const got = graded.reduce((s, q) => s + Number(q.score || 0), 0);
    const ratio = max > 0 ? got / max : null;
    return `<tr><th scope="row"><span class="db-code">${h(o.code || '')}</span> ${h(o.description)}</th>
      <td>${qs.length}</td><td>${graded.length}</td>
      <td>${ratio == null ? '<span class="muted">Chưa có căn cứ</span>' : `<b>${dbNum(got)}</b>/${dbNum(max)} · ${Math.round(ratio * 100)}%`}</td></tr>`;
  });
  return `<details class="db-eval-fold" open><summary>Độ phủ căn cứ theo mục tiêu · ${prep.objectives.length} mục tiêu</summary>
    ${dbTable(['Mục tiêu', 'Số câu', 'Đã chấm', 'Điểm đạt'], rows, 'Độ phủ căn cứ')}</details>`;
}

function dbEvalEmptyDraft(prep) {
  return `<section class="panel db-eval-empty">
    <h2>Chưa có bản nhận xét</h2>
    <p class="lead">Bấm <b>Nhận xét bằng AI</b> để máy chủ tính điểm theo từng mục tiêu, rồi để mô hình viết câu nhận xét có dẫn chứng cứ.
    Máy chủ sẽ loại bỏ câu không nêu được căn cứ và hiển thị danh sách câu bị loại để bạn kiểm tra.</p>
    <p class="muted">Bài làm có ${prep.questions.filter((q) => q.score != null).length}/${prep.questions.length} câu đã chấm. Câu chưa chấm không được dùng làm căn cứ.</p>
  </section>`;
}

/* Tên khối đánh giá lấy từ máy chủ để luôn khớp cấp học (tiểu học: “Kết quả học tập” /
   “Phẩm chất, năng lực”; THCS–THPT: “Kết quả học tập” / “Kết quả rèn luyện”). */
function dbEvalLearningTitle(result) {
  return (result && result.framework && result.framework.learning_title) || 'Học tập';
}
function dbEvalQualityTitle(result) {
  return (result && result.framework && result.framework.quality_title) || 'Phẩm chất, năng lực';
}

/* Dòng ghi căn cứ pháp lý của thang mức đang dùng. */
function dbEvalFrameworkNote(result) {
  const fw = result && result.framework;
  if (!fw || !fw.citation) return '';
  return `<p class="db-eval-engine">${ic('info', 15)}
    Mức “${h((result.stats || {}).band_label || '')}” và “${h((result.quality || {}).label || '')}”
    gọi theo ${h(fw.citation)} (${h(fw.label || '')}), quy đổi từ điểm từng câu của bài làm này.
    Các Thông tư xếp mức theo điểm trung bình môn học kì/cả năm; đây là gợi ý cho nhận xét,
    không thay thế xếp loại chính thức của nhà trường.</p>`;
}

/* Khối hiển thị bản nháp/nhận xét đã lưu. */
function dbEvalDraftView(result, prep) {
  const draft = DB_EVAL.draft || {};
  const stats = result.stats || {};
  const quality = result.quality || {};
  const edited = DB_EVAL.edited || {};
  const objEdits = edited.objectives || {};
  const head = `<div class="db-eval-summary">
    ${dbRepStat({ icon: 'grade', label: 'Điểm bài làm', value: stats.score10 == null ? '—' : dbNum(stats.score10) + '/10', hint: `${dbNum(stats.score_total)}/${dbNum(stats.max_total)} điểm · ${stats.graded}/${stats.total} câu`, bar: stats.ratio == null ? null : stats.ratio * 100, tone: 'brand' })}
    ${dbRepStat({ icon: 'check', label: dbEvalLearningTitle(result), value: stats.band_label || '—', hint: 'Xếp mức theo điểm từng câu', tone: quality.tone === 'bad' ? 'need' : 'good' })}
    ${dbRepStat({ icon: 'target', label: dbEvalQualityTitle(result), value: quality.label || '—', hint: quality.reason || '', tone: quality.tone === 'bad' ? 'need' : 'good' })}
    ${dbRepStat({ icon: 'questions', label: 'Câu bỏ trống', value: stats.blank == null ? '—' : String(stats.blank), hint: `${stats.answered || 0} câu có trả lời`, tone: stats.blank > 0 ? 'need' : 'good' })}
  </div>
  <p class="db-eval-engine">${ic(draft.engine === 'gemini' ? 'spark' : 'info', 15)}
    ${draft.engine === 'gemini' ? `Nhận xét do mô hình ${h(draft.model || '')} viết từ chứng cứ; số liệu tính tại máy chủ.` : `Chưa gọi được mô hình (${h(draft.reason || 'chưa có API key')}). Câu nhận xét dựng từ chính chứng cứ đã chấm.`}
  </p>${dbEvalFrameworkNote(result)}`;
  const objRows = (result.objectives || []).map((o) => {
    const edit = objEdits[o.objective_id] || {};
    const comment = edit.comment != null ? edit.comment : o.comment;
    const suggestion = edit.suggestion != null ? edit.suggestion : o.suggestion;
    return `<article class="db-eval-obj${o.edited || objEdits[o.objective_id] ? ' is-edited' : ''}" data-objective="${h(o.objective_id)}">
      <header><span class="db-code">${h(o.objective_code || '')}</span>
        <div><b>${h(o.objective_description || '')}</b>${o.lesson_title ? `<small class="muted">${h(o.lesson_title)}</small>` : ''}</div>
        <span class="db-eval-obj-grade">${o.ratio == null ? '<span class="pill plain">Chưa có căn cứ</span>' : `${dbPill(o.band_label || '', o.ratio >= 0.8 ? 'good' : o.ratio >= 0.5 ? 'prog' : 'need')} <span class="muted">${dbNum(o.score10)}/10</span>`}</span></header>
      <label class="db-eval-field"><span class="sr">Nhận xét mục tiêu ${h(o.objective_code || '')}</span>
        <textarea rows="2" maxlength="900" data-input="evalObjComment" data-objective="${h(o.objective_id)}" placeholder="Nhận xét phải nêu căn cứ (mã câu, câu trả lời, điểm)">${h(comment || '')}</textarea></label>
      <label class="db-eval-field"><span class="sr">Gợi ý cho mục tiêu ${h(o.objective_code || '')}</span>
        <input type="text" maxlength="500" data-input="evalObjSuggestion" data-objective="${h(o.objective_id)}" placeholder="Việc cần làm tiếp theo (không bắt buộc)" value="${h(suggestion || '')}"></label>
      <details class="db-eval-evidence"><summary>${ic('check', 14)} Căn cứ đã dùng · ${(o.evidence || []).length}</summary>
        <ul>${(o.evidence || []).map((x) => `<li>${h(x)}</li>`).join('') || '<li class="muted">Mục tiêu chưa có câu hỏi được chấm.</li>'}</ul></details>
    </article>`;
  }).join('');
  const rejected = Array.isArray(result.rejected) ? result.rejected : [];
  return `${head}
  <section class="panel" aria-labelledby="db-h-evobj">
    <div class="row between"><div><h2 id="db-h-evobj">Nhận xét theo mục tiêu</h2>
      <p class="lead">Sửa trực tiếp nếu cần; nội dung bạn sửa sẽ được lưu nguyên văn. Mục tiêu không có căn cứ không được nhận xét.</p></div>
      ${dbBtn(ic('refresh', 15) + ' Tạo lại', 'evalRun', { kind: prep.kind, id: prep.work.id, student: prep.studentId }, 'light mini')}</div>
    ${objRows || dbEmpty('Bài làm chưa có mục tiêu nào được chấm để nhận xét.')}
  </section>
  ${dbEvalSummaryEditor(result)}
  ${rejected.length ? `<section class="panel db-eval-rejected" aria-labelledby="db-h-evrej">
    <h2 id="db-h-evrej">Câu bị loại vì thiếu chứng cứ (${rejected.length})</h2>
    <p class="lead">Hệ thống tự loại các câu không dẫn chiếu câu hỏi/mục tiêu hoặc nêu số liệu không có trong bài làm. Bạn có thể viết lại nếu thấy cần.</p>
    <ul>${rejected.map((x) => `<li><span class="pill need">${h(x.scope)}</span> ${h(x.text)} <span class="muted">— ${h(x.reason)}</span></li>`).join('')}</ul>
  </section>` : ''}
  <section class="panel db-eval-actions-foot">
    ${dbBtn(ic('save', 16) + ' Lưu bản đã duyệt', 'evalSave', { kind: prep.kind, id: prep.work.id, student: prep.studentId }, '')}
    ${dbBtn('Bỏ bản nháp', 'evalDiscard', {}, 'light')}
  </section>`;
}

/* Kết luận chung (điểm mạnh / cần cải thiện / tóm tắt) — sửa được như từng mục tiêu. */
function dbEvalSummaryEditor(result) {
  const edited = DB_EVAL.edited || {};
  const strengths = (Array.isArray(edited.strengths) ? edited.strengths : result.strengths) || [];
  const improvements = (Array.isArray(edited.improvements) ? edited.improvements : result.improvements) || [];
  const summary = edited.summary == null ? (result.summary || '') : edited.summary;
  return `<section class="panel" aria-labelledby="db-h-evs">
    <h2 id="db-h-evs">Kết luận chung</h2>
    <p class="lead">Các câu này cũng phải nêu căn cứ; hệ thống đã loại câu chung chung trước khi hiển thị.</p>
    <div class="db-eval-two">
      <div><h3>Điểm mạnh</h3><ul class="db-eval-bullets">${strengths.length ? strengths.map((s) => `<li>${h(s)}</li>`).join('') : '<li class="muted">Chưa có câu nào đủ căn cứ.</li>'}</ul></div>
      <div><h3>Cần cải thiện</h3><ul class="db-eval-bullets">${improvements.length ? improvements.map((s) => `<li>${h(s)}</li>`).join('') : '<li class="muted">Chưa có câu nào đủ căn cứ.</li>'}</ul></div>
    </div>
    <label class="db-eval-field"><span>Tóm tắt dành cho học sinh &amp; phụ huynh</span>
      <textarea rows="3" maxlength="900" data-input="evalSummary" placeholder="Tóm tắt 2–3 câu, nêu đúng số liệu và câu hỏi cụ thể">${h(summary)}</textarea></label>
  </section>`;
}

/* Xem lại bản đã lưu (read-only) + nút tạo bản mới. */
function dbEvalSavedView(saved, prep) {
  const result = saved.result || {};
  const stats = result.stats || {};
  const quality = result.quality || {};
  return `<section class="panel db-eval-saved" aria-labelledby="db-h-evsv">
    <div class="row between"><div><h2 id="db-h-evsv">Nhận xét đã lưu</h2>
      <p class="lead">Duyệt ngày ${h(dbDateTime(saved.approved_at || saved.created_at))}${saved.edited ? ' · có chỉnh sửa của giáo viên' : ''} · ${h(saved.engine || '')}${saved.model ? ' · ' + h(saved.model) : ''}</p></div>
      ${dbBtn(ic('spark', 15) + ' Tạo bản mới', 'evalRun', { kind: prep.kind, id: prep.work.id, student: prep.studentId }, 'light')}</div>
    <div class="db-eval-summary">
      ${dbRepStat({ icon: 'grade', label: 'Điểm bài làm', value: stats.score10 == null ? '—' : dbNum(stats.score10) + '/10', hint: `${dbNum(stats.score_total)}/${dbNum(stats.max_total)} điểm`, bar: stats.ratio == null ? null : stats.ratio * 100, tone: 'brand' })}
      ${dbRepStat({ icon: 'check', label: dbEvalLearningTitle(result), value: stats.band_label || '—', hint: 'Theo thang điểm của lớp', tone: 'good' })}
      ${dbRepStat({ icon: 'target', label: dbEvalQualityTitle(result), value: quality.label || '—', hint: quality.reason || '', tone: quality.tone === 'bad' ? 'need' : 'good' })}
    </div>
    ${(result.objectives || []).map((o) => `<article class="db-eval-obj is-saved"><header><span class="db-code">${h(o.objective_code || '')}</span>
      <div><b>${h(o.objective_description || '')}</b></div>
      <span class="db-eval-obj-grade">${o.ratio == null ? '<span class="pill plain">Chưa có căn cứ</span>' : dbPill(o.band_label || '', o.ratio >= 0.8 ? 'good' : o.ratio >= 0.5 ? 'prog' : 'need')}</span></header>
      <p>${h(o.comment || '')}</p>
      ${o.suggestion ? `<p class="muted">${ic('arrow', 14)} ${h(o.suggestion)}</p>` : ''}
      ${(o.evidence || []).length ? `<details class="db-eval-evidence"><summary>Căn cứ</summary><ul>${o.evidence.map((x) => `<li>${h(x)}</li>`).join('')}</ul></details>` : ''}
    </article>`).join('')}
    ${result.summary ? `<p class="db-eval-saved-summary"><b>Tóm tắt:</b> ${h(result.summary)}</p>` : ''}
  </section>`;
}

/* Danh sách bài đã có nhận xét đã lưu, để mở nhanh. */
function dbEvalRecentList(d, kind, works) {
  const saved = d.saved || [];
  if (!saved.length) return '';
  const workById = dbById(works);
  const profiles = d.profiles || {};
  const rows = saved.slice(0, 20).map((s) => {
    const st = (s.result && s.result.stats) || {};
    return `<tr><th scope="row">${h(s.work_title || (workById[s.work_id] || {}).title || '')}</th>
      <td>${h((profiles[s.student_id] || {}).full_name || '—')}</td>
      <td>${h(st.band_label || '—')}</td>
      <td>${h((s.result && s.result.quality && s.result.quality.label) || '—')}</td>
      <td class="db-rep-date">${h(dbDateTime(s.approved_at || s.created_at))}</td>
      <td class="db-cell-actions">${dbBtn('Mở', 'evalOpenSaved', { kind, work: s.work_id, student: s.student_id }, 'light mini')}</td></tr>`;
  });
  return `<section class="panel" aria-labelledby="db-h-evrec"><h2 id="db-h-evrec">Nhận xét đã duyệt gần đây</h2>
    ${dbTable(['Bài', 'Học sinh', 'Học tập', 'Phẩm chất, năng lực', 'Duyệt lúc', '<span class="sr">Mở</span>'], rows, 'Nhận xét đã lưu')}</section>`;
}

/* ===== Thao tác ===== */
/* Nút “Mở bài làm” là button (không phải form) nên đọc thẳng giá trị các ô chọn trên màn hình. */
function dbEvalPickRoute() {
  const kindEl = document.getElementById('db-ev-kind');
  const workEl = document.getElementById('db-ev-work');
  const stuEl = document.getElementById('db-ev-student');
  const kind = kindEl && kindEl.value === 'assessment' ? 'assessment' : 'assignment';
  const arg = { kind };
  if (workEl && workEl.value) arg.id = workEl.value;
  if (stuEl && stuEl.value) arg.student = stuEl.value;
  return arg;
}
function dbEvalResetDraft() {
  DB_EVAL.draft = null; DB_EVAL.edited = null; DB_EVAL.error = ''; DB_EVAL.runner = null;
}
DB_ACT.evalApply = () => { dbEvalResetDraft(); return dbGo('eval_auto', dbEvalPickRoute()); };
DB_ACT.evalSwitchKind = (el) => { dbEvalResetDraft(); return dbGo('eval_auto', { kind: el.value === 'assessment' ? 'assessment' : 'assignment' }); };
DB_ACT.evalSwitchWork = (el) => {
  const kind = DB.arg.kind === 'assessment' ? 'assessment' : 'assignment';
  dbEvalResetDraft();
  return dbGo('eval_auto', { kind, ...(el.value ? { id: el.value } : {}), ...(DB.arg.student ? { student: DB.arg.student } : {}) });
};
DB_ACT.evalSwitchStudent = (el) => {
  const kind = DB.arg.kind === 'assessment' ? 'assessment' : 'assignment';
  dbEvalResetDraft();
  return dbGo('eval_auto', { kind, ...(DB.arg.id ? { id: DB.arg.id } : {}), ...(el.value ? { student: el.value } : {}) });
};

/* Gọi mô hình: giữ nguyên nội dung đã nhập nếu có lỗi. */
DB_ACT.evalRun = async (el) => {
  if (DB_EVAL.busy) return;
  const kind = el.dataset.kind === 'assessment' ? 'assessment' : 'assignment';
  const work = dbEvalResolveTarget(DB.data, kind, el.dataset.id);
  if (!work) return toast('Không tìm thấy bài cần nhận xét.');
  const prep = dbEvalPrepare(kind, work, el.dataset.student, DB.data);
  if (!prep.questions.length) return toast('Bài làm chưa có câu hỏi nào để nhận xét.');
  if (!prep.questions.some((q) => q.score != null)) return toast('Bài làm chưa được chấm câu nào nên chưa có căn cứ nhận xét.');
  if (!prep.objectives.length) return toast('Bài làm chưa gắn mục tiêu học tập nào nên chưa có căn cứ nhận xét.');
  DB_EVAL.busy = true; DB_EVAL.error = ''; DB_EVAL.draft = null; DB_EVAL.edited = null;
  DB_EVAL.runner = { kind, workId: work.id, studentId: el.dataset.student };
  render();
  try {
    const data = await dbEvalRun(prep);
    DB_EVAL.draft = data;
    if (!data || !data.result) throw new Error('Máy chủ không trả về bản nhận xét.');
    if (data.engine === 'fallback' && data.reason) DB_EVAL.error = 'Chưa gọi được mô hình: ' + data.reason + ' Câu hiển thị bên dưới dựng từ chính chứng cứ đã chấm.';
  } catch (err) {
    DB_EVAL.error = (err && err.message) || 'Không tạo được nhận xét.';
    DB_EVAL.draft = null;
    dbLogError(err);
  } finally {
    DB_EVAL.busy = false;
    render();
  }
};

DB_ACT.evalDiscard = () => { DB_EVAL.draft = null; DB_EVAL.edited = null; DB_EVAL.error = ''; DB_EVAL.runner = null; render(); };

DB_ACT.evalOpenSaved = (el) => {
  const kind = el.dataset.kind === 'assessment' ? 'assessment' : 'assignment';
  return dbGo('eval_auto', { kind, id: el.dataset.work, student: el.dataset.student });
};

DB_ACT.evalLoadSaved = (el) => {
  const saved = ((DB.data && DB.data.saved) || []).find((x) => x.ref_id === el.dataset.ref)
    || DB_EVAL.saved[dbEvalRefKey(el.dataset.kind, el.dataset.student)];
  if (!saved) return toast('Không tìm thấy bản nhận xét đã lưu.');
  /* Đưa bản đã lưu vào khung nháp để giáo viên có thể sửa và lưu lại. */
  DB_EVAL.draft = { result: saved.result, engine: saved.engine, model: saved.model, reason: '' };
  DB_EVAL.edited = null;
  DB_EVAL.runner = { kind: el.dataset.kind, workId: el.dataset.id, studentId: el.dataset.student };
  render();
  toast('Đã mở bản nhận xét đã lưu để chỉnh sửa.');
};

/* Sửa từng câu: ghi vào DB_EVAL.edited, không vẽ lại (giữ vị trí con trỏ). */
DB_UI.evalObjComment = DB_UI.evalObjComment || {};
DB_ACT.evalObjComment = (el) => {
  const id = el.dataset.objective;
  DB_EVAL.edited = DB_EVAL.edited || { objectives: {} };
  DB_EVAL.edited.objectives = DB_EVAL.edited.objectives || {};
  DB_EVAL.edited.objectives[id] = { ...(DB_EVAL.edited.objectives[id] || {}), comment: String(el.value || '') };
};
DB_ACT.evalObjSuggestion = (el) => {
  const id = el.dataset.objective;
  DB_EVAL.edited = DB_EVAL.edited || { objectives: {} };
  DB_EVAL.edited.objectives = DB_EVAL.edited.objectives || {};
  DB_EVAL.edited.objectives[id] = { ...(DB_EVAL.edited.objectives[id] || {}), suggestion: String(el.value || '') };
};
DB_ACT.evalSummary = (el) => {
  DB_EVAL.edited = DB_EVAL.edited || { objectives: {} };
  DB_EVAL.edited.summary = String(el.value || '');
};

/* Lưu bản đã duyệt vào work_evaluations; bảng tổng hợp dùng lại đúng nội dung này. */
DB_ACT.evalSave = (el) => dbRun(el, async () => {
  const result = dbEvalDraftResult();
  if (!result) throw new Error('Chưa có bản nhận xét để lưu.');
  const kind = el.dataset.kind === 'assessment' ? 'assessment' : 'assignment';
  const work = dbEvalResolveTarget(DB.data, kind, el.dataset.id);
  if (!work) throw new Error('Không tìm thấy bài làm.');
  const prep = dbEvalPrepare(kind, work, el.dataset.student, DB.data);
  const edited = DB_EVAL.edited && (DB_EVAL.edited.summary != null || Object.keys(DB_EVAL.edited.objectives || {}).length);
  const saved = await dbEvalSave(prep, { ...result, comments: dbEvalCommentText(result) ? dbEvalCommentText(result).split(/(?<=\.)\s+/).filter(Boolean) : [] }, {
    engine: (DB_EVAL.draft && DB_EVAL.draft.engine) || 'gemini',
    model: (DB_EVAL.draft && DB_EVAL.draft.model) || '',
    edited: !!edited,
  });
  /* Ghi xong ở lại màn hình: giữ nguyên nội dung vừa duyệt để giáo viên đối chiếu,
     không nạp lại trang (nạp lại sẽ mất bản nháp đang xem). */
  DB_EVAL.saved[dbEvalRefKey(kind, prep.studentId)] = saved;
  if (DB.data && Array.isArray(DB.data.saved)) {
    DB.data.saved = [...DB.data.saved.filter((x) => x.ref_id !== saved.ref_id), saved];
  }
  DB_EVAL.draft = null; DB_EVAL.edited = null; DB_EVAL.runner = null;
  toast('Đã lưu nhận xét cho ' + prep.studentName + '.');
  render();
  return false;
});
