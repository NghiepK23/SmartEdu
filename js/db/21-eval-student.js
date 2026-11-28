/* EducMind · js/db/21-eval-student.js
   Học sinh xem nhận xét bài làm của chính mình.

   Bản nhận xét do giáo viên duyệt ở trang “Nhận xét tự động” được lưu trong
   `work_evaluations` (id = id bài nộp hoặc lượt làm). Học sinh đọc đúng bản của mình
   qua Firestore Rules, rồi màn hình này trình bày lại cho dễ hiểu:

     · Điểm và hai trạng thái trạng thái “Học tập” / “Phẩm chất, năng lực”,
       kèm lời giải thích ngắn vì sao xếp mức đó (máy chủ tính bằng điểm từng câu).
     · Hai cột “Em làm tốt” / “Em cần cố gắng”.
     · Nhận xét theo từng mục tiêu, mỗi câu đều kèm phần “Căn cứ” mở ra được — chính là
       câu hỏi, câu trả lời và điểm của em. Học sinh thấy ngay vì sao thầy cô nhận xét như vậy.
     · Mục tiêu chưa đủ căn cứ được nói rõ là “chưa đủ căn cứ”, không có lời nhận xét suông.

   Không có bản duyệt thì không hiện khối nào — tránh để học sinh hiểu nhầm là đã có nhận xét. */

/* Bản nhận xét đã duyệt của một bài nộp/lượt làm, nếu có. */
/* Chỉ nhận bản đã duyệt: bản nháp của giáo viên không bao giờ tới tay học sinh.
   Rules cũng chặn (approved == true khi tạo) — kiểm tra ở đây là lớp bảo vệ thứ hai. */
function dbEvalApproved(rec) {
  return !!(rec && rec.approved !== false && rec.result);
}

function dbEvalStudentRecord(list, refId) {
  if (!refId) return null;
  return (list || []).find((x) => x && x.ref_id === refId && dbEvalApproved(x)) || null;
}

/* Nạp nhận xét của học sinh cho một danh sách bài nộp và/hoặc lượt làm. */
async function dbEvalStudentLoad({ submissions = [], attempts = [] } = {}) {
  const ids = [...submissions.map((s) => s && s.id), ...attempts.map((t) => t && t.id)].filter(Boolean);
  if (!ids.length) return [];
  try {
    return await dbCallIn(EducMindDB.listWorkEvaluations, ids);
  } catch (_) {
    /* Chưa cấu hình quyền đọc hoặc mất mạng: không được làm hỏng trang kết quả của em. */
    return [];
  }
}

const dbEvalToneClass = (tone) => (tone === 'good' ? 'good' : tone === 'bad' ? 'need' : 'prog');

/* Điểm thang 10 theo đúng quy định: giữ nguyên nếu là số nguyên, nếu có phần lẻ thì
   đúng MỘT chữ số thập phân (TT 22/2021 Điều 5 với THCS–THPT; TT 27/2020 Điều 7d với
   tiểu học — tiểu học chỉ dùng số nguyên). */
function dbEvalScoreText(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const rounded = Math.round(n * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return text.replace('.', ',');
}

/* Khối nhận xét của học sinh. Dùng lại đúng các lớp CSS của trang giáo viên. */
function dbEvalStudentPanel(record) {
  if (!dbEvalApproved(record)) return '';
  const r = record.result;
  const stats = r.stats || {};
  const quality = r.quality || {};
  /* Khối tên mức do máy chủ trả về; bản ghi cũ chưa có thì dùng nhãn trung tính. */
  const fw = r.framework || {};
  const objectives = (r.objectives || []).filter((o) => o && o.comment);
  const noEvidence = (r.no_evidence || []).filter((o) => o && o.comment);
  const strengths = (r.strengths || []).filter(Boolean);
  const improvements = (r.improvements || []).filter(Boolean);
  const approvedAt = record.approved_at || record.created_at || '';
  /* Điểm 0–10 do máy chủ tính sẵn: số nguyên hoặc một chữ số thập phân (TT 22/2021 Điều 5,
     TT 27/2020 Điều 7d). Dùng thẳng giá trị đã làm tròn, không làm tròn lại ở giao diện. */
  const scoreText = stats.max_total ? `${dbNum(stats.score_total)}/${dbNum(stats.max_total)}` : '—';
  const learningTone = dbEvalToneClass(stats.tone);

  const objCards = objectives.map((o) => {
    const title = o.objective_code ? `${h(o.objective_code)} · ${h(o.objective_description || '')}` : h(o.objective_description || 'Nội dung học tập');
    const band = o.band_label ? `<span class="pill ${dbEvalToneClass(o.band_label === 'Nắm vững' ? 'good' : o.band_label === 'Còn yếu' ? 'bad' : 'prog')}">${h(o.band_label)}</span>` : '';
    const ev = (o.evidence || []).filter(Boolean);
    return `<article class="db-eval-obj is-saved">
      <header><div><b>${title}</b>${o.lesson_title ? `<small class="muted">${h(o.lesson_title)}</small>` : ''}</div>
        <div class="db-eval-obj-grade">${band}${o.score10 != null ? `<span class="muted">${dbEvalScoreText(o.score10)}/10</span>` : ''}</div></header>
      <p>${h(o.comment)}</p>
      ${o.suggestion ? `<p class="muted">${ic('target', 14)} Gợi ý: ${h(o.suggestion)}</p>` : ''}
      ${ev.length ? `<details class="db-eval-evidence"><summary>${ic('list', 14)} Căn cứ từ bài làm của em (${ev.length})</summary>
        <ul>${ev.map((e) => `<li>${h(e)}</li>`).join('')}</ul></details>` : ''}
    </article>`;
  }).join('');

  return `<section class="panel db-eval db-eval-mine" aria-labelledby="db-h-evmine">
    <div class="db-eval-head">
      <span class="db-eval-kicker">Nhận xét bài làm của em</span>
      <h2 id="db-h-evmine">${h((r.work && r.work.title) || record.work_title || 'Bài làm')}</h2>
      <p class="lead">${approvedAt ? `Giáo viên duyệt ngày ${dbDateTime(approvedAt)}.` : ''} Mỗi nhận xét dưới đây đều dựa trên câu trả lời và điểm của chính bài làm này.</p>
    </div>
    <div class="db-eval-summary">
      <div class="db-rep-stat"><span>Điểm bài làm</span><b>${scoreText}</b><small class="muted">${stats.graded != null ? `${stats.graded}/${stats.total} câu đã chấm` : ''}</small></div>
      <div class="db-rep-stat"><span>${h(fw.learning_title || 'Học tập')}</span><b>${stats.band_label ? `<span class="pill ${learningTone}">${h(stats.band_label)}</span>` : '—'}</b><small class="muted">tính từ điểm từng câu</small></div>
      <div class="db-rep-stat"><span>${h(fw.quality_title || 'Phẩm chất, năng lực')}</span><b>${quality.label ? `<span class="pill ${dbEvalToneClass(quality.tone)}">${h(quality.label)}</span>` : '—'}</b><small class="muted">${h(quality.reason || '')}</small></div>
    </div>
    ${strengths.length || improvements.length ? `<div class="db-eval-two">
      <div><h3>${ic('check', 15)} Em làm tốt</h3><ul class="db-eval-bullets">${strengths.length ? strengths.map((s) => `<li>${h(s)}</li>`).join('') : '<li class="muted">Chưa có điểm mạnh nào được ghi nhận riêng.</li>'}</ul></div>
      <div><h3>${ic('target', 15)} Em cần cố gắng</h3><ul class="db-eval-bullets">${improvements.length ? improvements.map((s) => `<li>${h(s)}</li>`).join('') : '<li class="muted">Không có điểm nào cần khắc phục thêm.</li>'}</ul></div>
    </div>` : ''}
    ${objCards ? `<h3 class="db-eval-subhead">Nhận xét theo từng nội dung học tập</h3>${objCards}` : ''}
    ${r.summary ? `<div class="db-prose db-eval-summary-text"><b>Tóm lại:</b> ${h(r.summary)}</div>` : ''}
    ${noEvidence.length ? `<details class="db-eval-fold"><summary>Nội dung chưa đủ căn cứ để nhận xét (${noEvidence.length})</summary>
      <ul class="db-eval-bullets">${noEvidence.map((o) => `<li>${h(o.objective_code ? o.objective_code + ' · ' : '')}${h(o.comment)}</li>`).join('')}</ul></details>` : ''}
    <p class="muted db-eval-engine">${ic('info', 14)} Điểm và mức đánh giá do hệ thống tính từ điểm từng câu đã chấm; phần chữ do trợ lý AI soạn từ đúng các căn cứ trên và được giáo viên duyệt trước khi hiển thị.${fw.citation ? ` Mức đánh giá gọi theo <b>${h(fw.citation)}</b>; nhận xét này là gợi ý của giáo viên cho bài làm, không thay thế xếp loại học kì/cả năm của nhà trường.` : ''}</p>
  </section>`;
}

/* Nhãn ngắn để học sinh thấy ngay là đã có nhận xét (dùng trong danh sách bài tập/kiểm tra). */
function dbEvalStudentBadge(record) {
  if (!dbEvalApproved(record)) return '';
  return dbPill(ic('chat', 13) + 'Đã có nhận xét', 'good');
}
