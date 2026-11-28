/* EducMind · js/db/20-eval-board.js
   Màn hình “Bảng nhận xét theo lớp” — kết quả tổng hợp đúng mẫu trong ảnh đính kèm:
     tiêu đề xanh “NHẬN XÉT HỌC SINH · LỚP … | CHUNG CẢ MÔN HỌC”,
     bảng STT · HỌ VÀ TÊN · HỌC TẬP · PHẨM CHẤT, NĂNG LỰC · NHẬN XÉT.
   Mỗi dòng lấy từ bản nhận xét ĐÃ DUYỆT của bài làm gần nhất có nhận xét; cột “Nhận xét”
   nối các câu nhận xét có chứng cứ. Học sinh chưa có bản duyệt: ghi rõ chưa có nhận xét
   và cho nút sang trang Nhận xét tự động để tạo.
   Xuất được Excel và Word theo đúng bố cục bảng (dùng lại DBTF). */

const DB_EVAL_BOARD = { saved: [], profiles: {}, members: [], assignments: [], assessments: [], loading: false };

DB_PAGES.eval = {
  title: 'Bảng nhận xét theo lớp',
  sub: 'Tổng hợp nhận xét đã duyệt của từng học sinh theo mẫu nhà trường; xuất Excel hoặc Word.',
  async load() {
    if (!DB.classId) return {};
    const [content, assignments, assessments, roster] = await Promise.all([
      dbLoadContent(),
      DB.course ? dbCall(EducMindDB.listAssignments(DB.course.id)) : [],
      DB.course ? dbCall(EducMindDB.listAssessments(DB.course.id)) : [],
      dbIsTeacher() ? dbLoadRoster() : { members: [], profiles: {} },
    ]);
    DB_EVAL_BOARD.loading = true;
    let saved = [];
    try {
      /* Nhận xét lưu trước đây gắn với lớp; giáo viên đọc theo teacher_id nên lọc lại theo lớp.
         Trang Báo cáo cũng đọc danh sách này khi xuất tệp. */
      saved = (await dbCallIn(EducMindDB.listWorkEvaluations, [...assignments.map((a) => a.id), ...assessments.map((e) => e.id)])).filter(Boolean);
    } catch (_) { saved = []; }
    DB_EVAL_BOARD.loading = false;
    return { ...content, assignments, assessments, saved, ...roster };
  },
  view(d) {
    if (!dbIsTeacher()) return `<section class="panel">${dbEmpty('Bảng nhận xét chỉ dành cho giáo viên.')}</section>`;
    if (!DB.classId) return `<section class="panel">${dbEmpty('Hãy chọn một lớp trước.')}</section>`;
    return dbEvalBoardView(d);
  },
};

/* ===== Dựng mô hình bảng =====
   Mỗi học sinh: bản nhận xét MỚI NHẤT trong các bản đã duyệt (so sánh approved_at/created_at). */
function dbEvalBoardRows(d) {
  const students = dbEvalStudents(d);
  const saved = (d.saved || []).filter((s) => s && s.student_id && s.result);
  const byStudent = dbGroup(saved, 'student_id');
  const phone = (v) => Number(String(v || '').replace(/\D/g, '')) || 0;
  const latest = {};
  for (const [sid, list] of Object.entries(byStudent)) {
    latest[sid] = list.slice().sort((a, b) => String(b.approved_at || b.created_at || '').localeCompare(String(a.approved_at || a.created_at || '')))[0];
  }
  return students.map((s) => {
    const rec = latest[s.id] || null;
    const result = rec ? rec.result : null;
    const comment = result ? dbEvalCommentText(result) : '';
    return {
      student: s,
      code: s.code || '',
      record: rec,
      result,
      learning: result && result.stats ? (result.stats.band_label || '') : '',
      quality: result && result.quality ? (result.quality.label || '') : '',
      comment,
      score10: result && result.stats ? result.stats.score10 : null,
      done: !!result,
    };
  });
}

/* Màu nhãn đúng mẫu giấy: Học tập xanh lá / xanh dương / đỏ; Phẩm chất xanh lá / xanh dương / cam.
   Chỉ dựa trên nhãn đã tính bằng số ở máy chủ, không tự suy diễn thêm. */
function dbEvalLearningTone(label) {
  /* Tiểu học (TT 27/2020) … */
  if (/^Hoàn thành tốt$/i.test(label)) return 'good';
  if (/^Hoàn thành$/i.test(label)) return 'prog';
  if (/^Chưa hoàn thành$/i.test(label)) return 'bad';
  /* … và THCS–THPT (TT 22/2021): Tốt / Khá / Đạt / Chưa đạt. */
  if (/^Tốt$/i.test(label)) return 'good';
  if (/^Khá$/i.test(label)) return 'prog';
  if (/^Đạt$/i.test(label)) return 'plain';
  if (/^Chưa đạt$/i.test(label)) return 'bad';
  return 'plain';
}
function dbEvalQualityTone(label) {
  if (/^Tốt$/i.test(label)) return 'good';
  if (/^Khá$/i.test(label)) return 'prog';
  if (/^Đạt$/i.test(label)) return 'prog';
  if (/^Cần cố gắng$/i.test(label)) return 'need';
  if (/^Chưa đạt$/i.test(label)) return 'need';
  return 'plain';
}

/* Màu nhãn theo chữ: tái dùng bảng màu của hệ thống, không dùng ảnh/emoji.
   So khớp nguyên nhãn — không dùng regex lỏng vì “Khá” và “Đạt” đều chứa “đạt”/“á”
   nên sẽ bị nhầm màu nếu chỉ soi chuỗi con. */
function dbEvalToneOf(label) {
  if (!label) return 'plain';
  const good = ['Hoàn thành tốt', 'Tốt', 'Nắm vững'];
  const bad = ['Chưa hoàn thành', 'Chưa đạt', 'Cần cố gắng', 'Còn yếu'];
  const mid = ['Hoàn thành', 'Khá', 'Đạt', 'Đạt một phần'];
  const clean = String(label).trim();
  if (good.some((x) => x.toLowerCase() === clean.toLowerCase())) return 'good';
  if (bad.some((x) => x.toLowerCase() === clean.toLowerCase())) return 'bad';
  if (mid.some((x) => x.toLowerCase() === clean.toLowerCase())) return 'plain';
  return 'plain';
}

function dbEvalBoardView(d) {
  const rows = dbEvalBoardRows(d);
  const className = (dbClass() || {}).name || '';
  const subject = (DB.course && DB.course.title) || '';
  const done = rows.filter((r) => r.done).length;
  const body = rows.map((r, i) => {
    const tone = dbEvalToneOf(r.learning);
    return `<tr>
      <td class="db-evboard-stt">${i + 1}</td>
      <th scope="row"><span class="db-evboard-name">${h(r.student.name)}</span>
        <small class="db-evboard-code">${h(r.code)}</small></th>
      <td>${r.done ? dbPill(h(r.learning), dbEvalLearningTone(r.learning)) : '<span class="db-evboard-dash">—</span>'}</td>
      <td>${r.done ? dbPill(h(r.quality), dbEvalQualityTone(r.quality)) : '<span class="db-evboard-dash">—</span>'}</td>
      <td class="db-evboard-comment">${r.comment ? h(r.comment) : `<span class="db-evboard-none">Chưa có nhận xét đã duyệt.</span> ${dbBtn('Tạo nhận xét', 'evalGoCreate', { student: r.student.id }, 'light mini')}`}</td>
    </tr>`;
  });
  return `<section class="panel db-evboard" aria-labelledby="db-h-evboard">
    <header class="db-evboard-head">
      <div class="db-evboard-actions">
        ${dbBtn(ic('spark', 15) + ' Nhận xét từng bài', 'go', { page: 'eval_auto' }, 'light mini')}
        ${dbBtn(ic('download', 15) + ' Xuất Excel', 'evalBoardExcel', {}, 'light mini')}
        ${dbBtn(ic('file-text', 15) + ' Xuất Word', 'evalBoardWord', {}, 'light mini')}
      </div>
    </header>
    <div class="db-evboard-banner" role="group" aria-label="Tiêu đề bảng nhận xét">
      <h2 id="db-h-evboard" class="db-evboard-title">NHẬN XÉT HỌC SINH · LỚP ${h(className)}</h2>
      <span class="db-evboard-sep" aria-hidden="true"></span>
      <span class="db-evboard-subtitle">CHUNG CÁC MÔN HỌC${subject ? ' · ' + h(subject.toUpperCase()) : ''}</span>
    </div>
    <p class="db-evboard-caption">${rows.length} học sinh · ${done} em đã có nhận xét duyệt · mỗi hàng lấy bản nhận xét mới nhất.</p>
    ${rows.length ? `<div class="tablewrap db-evboard-wrap"><table class="db-evboard-table">
      <caption class="sr">Bảng nhận xét học sinh lớp ${className}${subject ? ' môn ' + subject : ''}</caption>
      <thead><tr><th scope="col">STT</th><th scope="col">Họ và tên</th><th scope="col">Học tập</th><th scope="col">Phẩm chất, năng lực</th><th scope="col">Nhận xét</th></tr></thead>
      <tbody>${body.join('')}</tbody></table></div>` : dbEmpty('Lớp chưa có học sinh.')}
    <p class="muted db-evboard-note">${ic('info', 14)} Cột “Học tập” và “Phẩm chất, năng lực” tính bằng điểm từng câu đã chấm của bài làm gần nhất;
      cột “Nhận xét” chỉ chứa các câu đã duyệt và có dẫn chiếu căn cứ. Học sinh chưa được duyệt nhận xét được để trống thay vì ghi lời chung.</p>
    <p class="muted db-evboard-note">${ic('info', 14)} Tên mức đọc theo cấp học của lớp: khối 1–5 dùng
      <b>Hoàn thành tốt / Hoàn thành / Chưa hoàn thành</b> và <b>Tốt / Đạt / Cần cố gắng</b> (Thông tư 27/2020/TT-BGDĐT);
      khối 6–12 dùng <b>Tốt / Khá / Đạt / Chưa đạt</b> (Thông tư 22/2021/TT-BGDĐT). Ô nào chưa có nhận xét đã duyệt
      thì không xếp mức. Mức ở đây gắn với từng bài làm, không thay thế xếp loại học kì/cả năm của nhà trường.</p>
  </section>`;
}

DB_ACT.evalGoCreate = (el) => dbGo('eval_auto', { kind: 'assignment', student: el.dataset.student });

/* ===== Xuất tệp ===== */
function dbEvalBoardExportModel() {
  const d = DB.data || {};
  const rows = dbEvalBoardRows(d);
  const className = (dbClass() || {}).name || '';
  const subject = (DB.course && DB.course.title) || '';
  const now = new Date();
  const dateLong = `ngày ${now.getDate()} tháng ${now.getMonth() + 1} năm ${now.getFullYear()}`;
  const org = typeof dbRepOrg === 'function' ? dbRepOrg() : {};
  const tableRows = rows.map((r, i) => [
    i + 1,
    r.code ? `${r.student.name} (${r.code})` : r.student.name,
    dbEvalExportCell(r.learning),
    dbEvalExportCell(r.quality),
    r.comment || 'Chưa có nhận xét đã duyệt.',
  ]);
  return {
    rows: tableRows,
    className,
    subject,
    title: 'NHẬN XÉT HỌC SINH',
    subtitle: `Lớp ${className}${subject ? ' · Môn ' + subject : ''} · Chung các môn học · ${rows.filter((r) => r.done).length}/${rows.length} học sinh đã có nhận xét`,
    headers: ['STT', 'Họ và tên', 'Học tập', 'Phẩm chất, năng lực', 'Nhận xét'],
    widths: [6, 26, 16, 20, 78],
    orgName: org.school ? (org.parent ? org.parent + ' – ' : '') + org.school : '',
    author: (DB.me && (DB.me.full_name || DB.me.email)) || '',
    placeDate: (org.city ? org.city + ', ' : '') + dateLong,
    recipients: ['Ban Giám hiệu nhà trường;', 'Phụ huynh học sinh;', 'Lưu: hồ sơ chủ nhiệm.'],
  };
}

/* Ô trạng thái trong tệp xuất: chưa có nhận xét thì để gạch ngang thuần, không tô màu giả. */
function dbEvalExportCell(label) {
  if (!label) return '—';
  const tone = dbEvalToneOf(label);
  return { v: label, tone: tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : undefined };
}

DB_ACT.evalBoardExcel = () => {
  const m = dbEvalBoardExportModel();
  DBTF.exportExcel(dbExportName('nhan-xet-hoc-sinh-' + (m.className || 'lop').replace(/\s+/g, '-').toLowerCase(), 'xlsx'), [{
    name: 'Nhận xét',
    title: `NHẬN XÉT HỌC SINH · LỚP ${m.className}`,
    headers: m.headers,
    align: ['center', 'left', 'center', 'center', 'left'],
    widths: m.widths,
    rows: m.rows,
    notes: ['Cột “Học tập” và “Phẩm chất, năng lực” do hệ thống tính từ điểm từng câu đã chấm; cột “Nhận xét” gồm các câu đã duyệt có dẫn chiếu căn cứ.'],
    signBlock: true,
  }], {
    title: m.title,
    subtitle: m.subtitle,
    orgName: m.orgName,
    author: m.author,
    subject: 'Nhận xét học sinh theo lớp',
  });
  toast('Đã xuất bảng nhận xét ra Excel.');
};

DB_ACT.evalBoardWord = () => {
  const m = dbEvalBoardExportModel();
  DBTF.exportWord(dbExportName('nhan-xet-hoc-sinh-' + (m.className || 'lop').replace(/\s+/g, '-').toLowerCase(), 'docx'), `NHẬN XÉT HỌC SINH · LỚP ${m.className}`, [{
    heading: 'CHUNG CÁC MÔN HỌC',
    text: m.subject ? `Môn ${m.subject}.` : '',
    table: { headers: m.headers, rows: m.rows, align: ['center', 'left', 'center', 'center', 'left'], widths: [6, 26, 16, 20, 32] },
    note: 'Ghi chú: “Học tập” và “Phẩm chất, năng lực” do hệ thống tính từ điểm từng câu đã chấm; “Nhận xét” chỉ gồm các câu đã duyệt và có dẫn chiếu căn cứ. Học sinh chưa có bản duyệt được ghi rõ thay vì nhận xét chung.',
    signatures: [{ title: 'GIÁO VIÊN BỘ MÔN', name: m.author }, { title: 'TỔ TRƯỞNG CHUYÊN MÔN' }, { title: 'BAN GIÁM HIỆU' }],
  }], {
    orgName: m.orgName,
    author: m.author,
    placeDate: m.placeDate,
    recipients: m.recipients,
    docLabel: 'BẢNG NHẬN XÉT HỌC SINH',
  });
  toast('Đã xuất bảng nhận xét ra Word.');
};
