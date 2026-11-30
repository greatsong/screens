/**
 * 당곡고 스탠바이미 작품 등록·관리 (Google Apps Script)
 *
 * 구글 설문으로 작품을 받는다. 학생 이메일 같은 개인정보는 이 프로젝트의 시트에만 두고,
 * GitHub(greatsong/screens)에는 공개해도 되는 항목만 올린다.
 *
 *   설문 제출 ─→ 시트 '작품'·'요청' (접수, 접수 메일)
 *   정기 동기화(평일 07:30·12:00·15:30) ─→ projects/registry.json 커밋 → GitHub가 검사·편성·배포
 *   10분마다 결과 확인 ←─ GitHub Pages의 projects/index.json, content.json → 상태 갱신, 제작자·교사 메일
 *   관리 화면의 긴급 정지·공지·B 시연 ─→ projects/control.json 바로 커밋
 *   관리 화면의 숨김 ─→ 등록부의 해당 작품만 바로 커밋 (다음 정기 동기화를 기다리지 않는다)
 *   급식 메뉴 투표(화면 터치·휴대폰 vote.html) ─→ doPost 로 받아 스크립트 속성 MEAL_VOTES·시트 '급식투표'에 쌓고, ?api=votes 로 날짜별 집계와 역대 인기 메뉴를 돌려준다
 *   게임 명예의 전당(화면 안 게임 site/games/*) ─→ 점수를 doPost 로 받아 시트 '게임기록'에 남기고, 순위 안이면 휴대폰(games/name.html)으로 닉네임을 받는다. ?api=games 로 순위를 돌려준다
 *
 * 스크립트 속성: GITHUB_TOKEN(필수), ADMIN_EMAILS(관리자 추가), REQUIRE_SCHOOL_LOGIN(true면 학교 계정 로그인 설문)
 * 주소: clasp 배포가 Deploy.gs에 적는다(STATUS_URL 학생용, ADMIN_URL 관리용). 스크립트 속성 WEBAPP_URL·ADMIN_URL이 있으면 그 값을 먼저 쓴다.
 * 학생은 메일의 링크(?t=토큰)로, 교사는 ?page=admin 으로 연다.
 * 설치 방법은 apps-script/SETUP.md 에 있다.
 */

const CONFIG = {
  REPO: 'greatsong/screens',
  SITE: 'https://greatsong.github.io/screens',
  TZ: 'Asia/Seoul',
  TITLE: '당곡고 스탠바이미',
  SYNC_TIMES: [[7, 30], [12, 0], [15, 30]], // 평일 정기 동기화. 구글 트리거는 ±15분 안에서 실행된다
  POLL_HOURS: [7, 19],                       // 결과 확인은 이 시간대에만 한다
};

// 설문 문항 제목. 설문을 만들 때와 응답을 읽을 때 같은 값을 사용한다.
const Q = {
  title: '작품명',
  url: '실행 주소',
  summary: '한 줄 소개',
  maker: '제작자 표시명',
  role: '제작자 구분',
  target: '어느 화면에 맞나요?',
  howTo: '체험 방법',
  tryUrl: '체험 전용 주소',
  demo: '자동 시연할 동작',
  email: '결과를 받을 이메일',
  consent: '공개 동의',
};
const TARGETS = { '큰 화면용': 'wide', '휴대폰용': 'mobile', '둘 다': 'both' };
// 작품 카드의 배지 (선생님 / 1·2·3학년)
const ROLES = { '선생님': 'teacher', '1학년': 'g1', '2학년': 'g2', '3학년': 'g3' };

const P_COLS = ['id', '상태', '작품명', '실행 주소', '한 줄 소개', '제작자 표시명', '제작자 구분', '화면', '체험 방법', '체험 전용 주소',
  '자동 시연 동작', '제작자 이메일', '제작자 확인', '교사', '보류', '기간 고정', '승인 시각', '번호', '짧은 주소', '검사',
  '문제', '동기화 ID', '알림 기록', '토큰', '수정 링크', '응답 ID', '접수 시각', '갱신 시각'];
const R_COLS = ['요청 ID', '시각', '종류', '작품 id', '내용', '상태', '처리 시각', '반영 확인 값', '비고'];

// 작품 상태 (시트 '작품'의 상태 열)
const S = {
  RECEIVED: '접수', WAIT_CHECK: '검사 대기', NEED_FIX: '보완 필요', WAIT_MAKER: '제작자 확인 대기',
  WAIT_TEACHER: '교사 검토 대기', WAIT_PUBLISH: '게시 대기', CHANGE_REQ: '수정 요청', LIVE: '게시 중', HIDDEN: '숨김',
};
// 요청 상태 (시트 '요청'의 상태 열)
const RS = { NEW: '접수', DOING: '처리 중', DONE: '반영 완료', HOLD: '보류' };
// 정기 동기화로 반영하는 요청 종류. 화면 제어와 숨김은 바로 반영한다.
const REGISTRY_TYPES = ['등록', '수정', '제작자 확인', '게시 승인', '기간 고정', '보류 해제'];

// ======================================================================
// 설치
// ======================================================================
function setup() {
  requireAdmin_();
  if (!prop_('SHEET_ID')) setProp_('SHEET_ID', SpreadsheetApp.create(CONFIG.TITLE + ' 작품 관리').getId());
  initSheets_();
  Logger.log('기존 수식의 문자 전환: ' + neutralizeSheetFormulas_() + '개');
  if (!prop_('FORM_ID')) {
    const form = createForm_();
    form.setDestination(FormApp.DestinationType.SPREADSHEET, prop_('SHEET_ID'));
    setProp_('FORM_ID', form.getId());
  }
  ensureFormItems_();
  installTriggers_();
  const form = FormApp.openById(prop_('FORM_ID'));
  Logger.log('설문(학생용) 주소: ' + form.getPublishedUrl());
  Logger.log('설문 편집: ' + form.getEditUrl());
  Logger.log('관리 시트: ' + ss_().getUrl());
  Logger.log('다음 순서: SETUP.md의 5단계(웹 앱 배포)를 진행하고 웹 앱 주소를 스크립트 속성 WEBAPP_URL에 넣습니다.');
}

function initSheets_() {
  const ss = ss_();
  ensureSheet_(ss, '작품', P_COLS);
  ensureSheet_(ss, '요청', R_COLS);
}

function ensureSheet_(ss, name, cols) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    sh.setFrozenRows(1);
    return sh;
  }
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  cols.filter((c) => head.indexOf(c) < 0).forEach((c, i) => sh.getRange(1, head.length + i + 1).setValue(c));
  return sh;
}

function createForm_() {
  // 학교 계정 로그인은 학교 구글 워크스페이스 계정에 설치하고 학생 계정이 있을 때만 켠다. 꺼 두면 설문에 이메일 문항이 생긴다.
  const login = prop_('REQUIRE_SCHOOL_LOGIN') === 'true';
  const form = FormApp.create(CONFIG.TITLE + ' 작품 등록');
  form.setDescription(TEXT.formDesc);
  form.setAllowResponseEdits(true);
  form.setConfirmationMessage(TEXT.formDone);
  if (login) {
    // 학교 계정으로 로그인해야 제출할 수 있고, 로그인한 이메일로 결과를 보낸다
    try { form.setRequireLogin(true); } catch (e) { Logger.log('학교 계정 로그인 설정 실패: ' + e); }
    try { form.setEmailCollectionType(FormApp.EmailCollectionType.VERIFIED); } catch (e) { form.setCollectEmail(true); }
  }
  const len = (n) => FormApp.createTextValidation().requireTextLengthLessThanOrEqualTo(n).build();
  const plen = (n) => FormApp.createParagraphTextValidation().requireTextLengthLessThanOrEqualTo(n).build();
  const url = () => FormApp.createTextValidation().requireTextIsUrl().build();
  form.addTextItem().setTitle(Q.title).setRequired(true).setValidation(len(40));
  form.addTextItem().setTitle(Q.url).setHelpText('https:// 로 시작하는, 이미 배포된 웹앱 주소').setRequired(true).setValidation(url());
  form.addTextItem().setTitle(Q.summary).setHelpText('핵심 기능을 한 문장으로 (80자 이내)').setRequired(true).setValidation(len(80));
  form.addTextItem().setTitle(Q.maker).setHelpText('화면에 표시할 이름 (예: 2학년 데이터팀). 실명을 쓰지 않아도 됩니다.').setRequired(true).setValidation(len(30));
  form.addMultipleChoiceItem().setTitle(Q.target).setChoiceValues(Object.keys(TARGETS)).setRequired(true);
  form.addParagraphTextItem().setTitle(Q.howTo).setHelpText('선택. 체험하는 사람이 처음 누를 곳 (120자 이내)').setValidation(plen(120));
  form.addTextItem().setTitle(Q.tryUrl).setHelpText('선택. 체험용으로 따로 만든 주소가 있으면 적습니다.').setValidation(url());
  form.addParagraphTextItem().setTitle(Q.demo).setHelpText('선택. 소개 영상에서 시연할 동작 2~3개를 한 줄에 하나씩 (예: 예시 불러오기)').setValidation(plen(300));
  if (!login) {
    form.addTextItem().setTitle(Q.email).setHelpText('검사 결과와 게시 안내를 받을 주소').setRequired(true)
      .setValidation(FormApp.createTextValidation().requireTextIsEmail().build());
  }
  form.addCheckboxItem().setTitle(Q.consent).setChoiceValues([TEXT.consent]).setRequired(true);
  return form;
}

// 설치한 뒤에 늘어난 문항과 시트 열을 채운다. 10분마다 결과를 확인할 때와 관리 화면을 열 때 불리므로
// setup을 다시 실행하지 않아도 된다. 다 채운 뒤에는 FORM_VERSION으로 건너뛴다.
const FORM_VERSION = '2';
function ensureFormItems_() {
  if (!prop_('FORM_ID') || prop_('FORM_VERSION') === FORM_VERSION) return;
  initSheets_();
  const form = FormApp.openById(prop_('FORM_ID'));
  const items = form.getItems();
  if (!items.some((it) => it.getTitle() === Q.role)) {
    form.addMultipleChoiceItem().setTitle(Q.role).setHelpText('작품 카드에 배지로 표시됩니다.')
      .setChoiceValues(Object.keys(ROLES)).setRequired(true);
    const maker = items.filter((it) => it.getTitle() === Q.maker)[0];
    if (maker) form.moveItem(form.getItems().length - 1, maker.getIndex() + 1); // 제작자 표시명 바로 아래로
  }
  setProp_('FORM_VERSION', FORM_VERSION);
}

function installTriggers_() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onFormSubmitTrigger_').forForm(prop_('FORM_ID')).onFormSubmit().create();
  CONFIG.SYNC_TIMES.forEach((hm) => {
    ScriptApp.newTrigger('scheduledSync_').timeBased().atHour(hm[0]).nearMinute(hm[1]).everyDays(1).inTimezone(CONFIG.TZ).create();
  });
  ScriptApp.newTrigger('pollResults_').timeBased().everyMinutes(10).create();
}

// ======================================================================
// 설문 접수
// ======================================================================
function onFormSubmitTrigger_(e) {
  withLock_(() => handleSubmission_(e.response));
}

function handleSubmission_(resp) {
  const a = {};
  resp.getItemResponses().forEach((ir) => { a[ir.getItem().getTitle()] = ir.getResponse(); });
  const t = table_('작품', P_COLS);
  let p = t.rows.filter((r) => r['응답 ID'] === resp.getId())[0];
  const isNew = !p;
  if (isNew) {
    p = { id: 'f' + Utilities.getUuid().replace(/-/g, '').slice(0, 7).toLowerCase(), '토큰': Utilities.getUuid(),
      '교사': 'pending', '보류': false, '접수 시각': now_(), '응답 ID': resp.getId(), '알림 기록': '' };
  }
  const email = (resp.getRespondentEmail && resp.getRespondentEmail()) || String(a[Q.email] || '');
  Object.assign(p, {
    '작품명': clean_(a[Q.title], 40), '실행 주소': clean_(a[Q.url], 300), '한 줄 소개': clean_(a[Q.summary], 80),
    '제작자 표시명': clean_(a[Q.maker], 30), '제작자 구분': ROLES[a[Q.role]] || '',
    '화면': TARGETS[a[Q.target]] || 'wide', '체험 방법': clean_(a[Q.howTo], 120),
    '체험 전용 주소': clean_(a[Q.tryUrl], 300), '자동 시연 동작': clean_(a[Q.demo], 300, true),
    '제작자 이메일': email.trim(), '제작자 확인': false, '수정 링크': resp.getEditResponseUrl(), '갱신 시각': now_(),
  });
  // 고친 작품은 다시 확인·승인을 받는다. 숨긴 작품은 고쳐 내도 숨김 그대로 둔다.
  if (!isNew && p['교사'] === 'approved') p['교사'] = 'pending';
  const problems = validate_(p);
  p['상태'] = problems.length ? S.NEED_FIX : S.RECEIVED;
  p['문제'] = problems.join('\n');
  if (isNew) t.add(p); else t.save(p);

  closeRequests_(p.id, ['수정 요청'], '제작자가 고쳐 제출');
  addRequest_(isNew ? '등록' : '수정', p.id, p['작품명'], problems.length ? RS.HOLD : RS.NEW, problems.length ? '입력 확인 필요' : '');
  mail_(p, problems.length ? 'invalid' : (isNew ? 'received' : 'edited'), { problems: problems });
  return p;
}

function clean_(v, max, multiline) {
  let s = String(v == null ? '' : v).trim();
  s = multiline ? s.replace(/\r/g, '') : s.replace(/\s+/g, ' ');
  return s.slice(0, max);
}

function validate_(p) {
  const out = [];
  const https = (u) => /^https:\/\/[^\s<>"]+$/i.test(u);
  if (!p['작품명']) out.push('작품명이 비어 있습니다.');
  if (!https(p['실행 주소'])) out.push('실행 주소는 https:// 로 시작해야 합니다. 학교 화면은 보안 연결(https) 주소만 실행할 수 있습니다.');
  if (p['체험 전용 주소'] && !https(p['체험 전용 주소'])) out.push('체험 전용 주소도 https:// 로 시작해야 합니다.');
  if (!p['한 줄 소개']) out.push('한 줄 소개가 비어 있습니다.');
  if (!p['제작자 표시명']) out.push('제작자 표시명이 비어 있습니다.');
  if (!p['제작자 이메일']) out.push('결과를 받을 이메일이 없습니다.');
  return out;
}

// ======================================================================
// GitHub로 보내기
// ======================================================================
function scheduledSync_() {
  const day = Number(fmt_(now_(), 'u')); // 1 월요일 ~ 7 일요일
  if (day >= 6) return;
  withLock_(() => syncRegistry_('정기'));
}

function runUrl_(r) { return r['체험 전용 주소'] || r['실행 주소']; }

function toRegistry_(r) {
  const e = {
    id: r.id, title: r['작품명'], url: r['실행 주소'], summary: r['한 줄 소개'], maker: r['제작자 표시명'],
    makerType: r['제작자 구분'] || '', target: r['화면'] || 'wide', howTo: r['체험 방법'] || '',
    demoSteps: String(r['자동 시연 동작'] || '').split('\n').map((x) => x.trim()).filter(Boolean),
    makerConfirmed: r['제작자 확인'] === true, teacher: r['교사'] || 'pending',
    approvedAt: r['승인 시각'] ? iso_(r['승인 시각']) : '', source: 'form',
  };
  if (r['체험 전용 주소']) e.tryUrl = r['체험 전용 주소'];
  if (r['기간 고정']) e.pinUntil = r['기간 고정'] instanceof Date ? fmt_(r['기간 고정'], 'yyyy-MM-dd') : String(r['기간 고정']).slice(0, 10);
  return e;
}

// 시트의 작품 전체를 등록부에 맞춘다. 사람이 직접 쓴 항목은 그대로 두고, 보류한 작품은 지난번 내용을 유지한다.
function syncRegistry_(why) {
  const t = table_('작품', P_COLS);
  const syncId = rid_('s');
  let targetSyncId = '';
  const valid = t.rows.filter((r) => r.id && !validate_(r).length);
  const held = {};
  valid.forEach((r) => { if (r['보류'] === true) held[r.id] = true; });
  const changed = updateRepoJson_('projects/registry.json', (reg) => {
    const old = reg.projects || [];
    const before = JSON.stringify(old);
    const manual = old.filter((p) => p.source !== 'form');
    const form = valid.map((r) => (held[r.id] ? old.filter((o) => o.id === r.id)[0] : toRegistry_(r))).filter(Boolean);
    reg.projects = manual.concat(form);
    if (JSON.stringify(reg.projects) !== before || !reg.syncId) reg.syncId = syncId;
    targetSyncId = reg.syncId;
  }, '등록부 동기화 (' + why + ')');

  valid.forEach((r) => {
    if (held[r.id]) return;
    if (targetSyncId) r['동기화 ID'] = targetSyncId;
    if (r['상태'] === S.RECEIVED) r['상태'] = S.WAIT_CHECK;
    t.save(r);
  });
  const reqs = table_('요청', R_COLS);
  reqs.rows.forEach((q) => {
    if (q['상태'] !== RS.NEW || REGISTRY_TYPES.indexOf(q['종류']) < 0 || held[q['작품 id']]) return;
    q['상태'] = RS.DOING;
    q['처리 시각'] = now_();
    q['반영 확인 값'] = targetSyncId;
    q['비고'] = changed ? why + ' 동기화로 GitHub에 보냄' : '같은 내용의 기존 배포 확인 대기';
    reqs.save(q);
  });
  return { changed: changed, syncId: targetSyncId };
}

// 등록부에서 작품 하나만 바로 고친다 (긴급 숨김). 다른 작품의 대기 중인 변경은 건드리지 않는다.
function patchRegistry_(id, patch, why) {
  const syncId = rid_('s');
  const changed = updateRepoJson_('projects/registry.json', (reg) => {
    const p = (reg.projects || []).filter((x) => x.id === id)[0];
    if (!p) return;
    Object.keys(patch).forEach((k) => { p[k] = patch[k]; });
    reg.syncId = syncId;
  }, why + ' (' + id + ')');
  return changed ? syncId : '';
}

// 화면 제어는 바로 커밋한다. 요청 id로 실제 화면에 반영됐는지 확인한다.
function setControl_(patch, why) {
  const requestId = rid_('a');
  updateRepoJson_('projects/control.json', (c) => {
    Object.keys(patch).forEach((k) => { c[k] = patch[k]; });
    c.requestId = requestId;
    c.updatedAt = iso_(now_());
    c.updatedBy = 'admin';
  }, '화면 제어: ' + why);
  return requestId;
}

// ======================================================================
// 결과 확인 (10분마다)
// ======================================================================
function pollResults_() {
  try { ensureFormItems_(); } catch (e) { Logger.log('설문 문항 갱신 실패: ' + e); }
  const h = Number(fmt_(now_(), 'H'));
  if (h < CONFIG.POLL_HOURS[0] || h >= CONFIG.POLL_HOURS[1]) return;
  withLock_(() => applyResults_(site_('projects/index.json'), site_('content.json')));
}

function idAtLeast_(live, target) {
  if (!target) return true;
  if (!live) return false;
  if (live === target) return true;
  // 예전 ID는 초, 새 ID는 밀리초까지 비교한다. 같은 초의 예전 ID 순서는 추측하지 않는다.
  const stamp = (id) => {
    const m = /^(\d{8}-\d{6})(\d{3})?-/.exec(String(id));
    return m ? m[1] + (m[2] || '000') : '';
  };
  const a = stamp(live), b = stamp(target);
  return !!(a && b && a > b);
}

function applyResults_(idx, content) {
  if (!idx) return;
  const map = {};
  (idx.projects || []).forEach((e) => { map[e.id] = e; });
  const t = table_('작품', P_COLS);
  const changedRows = [];

  t.rows.forEach((r) => {
    const e = map[r.id];
    if (!e || r['상태'] === S.RECEIVED) return;
    if (!idAtLeast_(idx.registrySyncId, r['동기화 ID'])) return; // 시트의 최신 내용이 아직 배포되지 않았다
    r['번호'] = e.no;
    r['짧은 주소'] = e.short;
    r['검사'] = e.status;
    // 편성 스크립트는 지금 주소로 검사한 결과만 인정하고, 아니면 unchecked로 내보낸다
    const fresh = e.run === runUrl_(r) && e.status !== 'unchecked';
    if (fresh) r['문제'] = (e.problems || []).join('\n');
    let next;
    if (r['교사'] === 'hidden') next = S.HIDDEN;
    else if (!fresh) next = S.WAIT_CHECK;
    else if (e.status === 'fail') next = S.NEED_FIX;
    else if (r['상태'] === S.CHANGE_REQ) next = S.CHANGE_REQ; // 제작자가 고쳐 낼 때까지 그대로
    else if (e.published) next = S.LIVE;
    else if (r['제작자 확인'] !== true) next = S.WAIT_MAKER;
    else if (r['교사'] === 'approved') next = S.WAIT_PUBLISH; // 승인했고 다음 동기화를 기다린다
    else next = S.WAIT_TEACHER;
    r['상태'] = next;

    if (next === S.NEED_FIX) notifyOnce_(r, 'fail:' + e.checkedAt, 'checkFail', { problems: e.problems || [] });
    if (next === S.WAIT_MAKER) notifyOnce_(r, 'confirm:' + e.checkedAt, 'askConfirm', { notes: e.problems || [] });
    if (next === S.LIVE) notifyOnce_(r, 'live:' + (r['승인 시각'] ? iso_(r['승인 시각']) : ''), 'published', { short: e.short });
    if (e.changedAfterApproval) {
      notifyOnce_(r, 'changed:' + e.fingerprint, 'changed', {});
      changedRows.push(r);
    }
    t.save(r);
  });

  // 요청이 실제 화면에 반영됐는지 확인한다 (배포 완료). 기기가 받았는지는 각 화면의 진단 정보로 확인한다.
  const reqs = table_('요청', R_COLS);
  reqs.rows.forEach((q) => {
    if (q['상태'] !== RS.DOING || !q['반영 확인 값']) return;
    const v = String(q['반영 확인 값']);
    const live = v.indexOf('-s') > 0 ? idx.registrySyncId :
      (v.indexOf('-n') > 0 ? (content && content.newsControlRequestId) : (content && content.controlRequestId));
    if (!idAtLeast_(live, v)) return;
    q['상태'] = RS.DONE;
    q['처리 시각'] = now_();
    q['비고'] = (q['비고'] ? q['비고'] + ' · ' : '') + '화면 배포 완료';
    reqs.save(q);
  });

  teacherDigest_(t.rows.filter((r) => r['상태'] === S.WAIT_TEACHER), changedRows);
}

function notifyOnce_(r, key, kind, extra) {
  const log = String(r['알림 기록'] || '').split('\n').filter(Boolean);
  if (log.indexOf(key) >= 0) return;
  mail_(r, kind, extra);
  r['알림 기록'] = log.concat([key]).slice(-20).join('\n');
}

// 교사에게는 검토할 작품이 바뀔 때만 한 통으로 묶어 보낸다
function teacherDigest_(waiting, changed) {
  const key = waiting.map((r) => r.id).concat(changed.map((r) => 'c:' + r.id)).sort().join(',');
  if (key === (prop_('DIGEST_KEY') || '')) return;
  if (!key) { setProp_('DIGEST_KEY', ''); return; } // 검토할 작품이 없어지면 기록만 비운다
  const line = (r, note) => '<li>' + esc_(r['작품명']) + ' · ' + esc_(r['제작자 표시명']) + (note ? ' · ' + note : '') + '</li>';
  const html = mailHtml_([
    '검토할 작품이 있습니다.',
    '<ul>' + waiting.map((r) => line(r, '')).join('') + changed.map((r) => line(r, '승인 뒤 작품이 바뀜')).join('') + '</ul>',
  ], adminUrl_() ? { href: adminUrl_(), label: '관리 화면 열기' } : null);
  MailApp.sendEmail({ to: Session.getEffectiveUser().getEmail(), subject: '[' + CONFIG.TITLE + '] 검토할 작품 ' + (waiting.length + changed.length) + '개',
    htmlBody: html, name: CONFIG.TITLE });
  setProp_('DIGEST_KEY', key); // 발송 실패 때는 다음 확인에서 다시 시도한다
}

// ======================================================================
// 제작자 화면 (내 작품 상태) — 메일의 링크로 연다. 토큰을 아는 사람만 볼 수 있다.
// ======================================================================
function doGet(e) {
  if (e && e.parameter && e.parameter.api === 'votes') return json_(mealVotes_());
  if (e && e.parameter && e.parameter.api === 'games') return json_(gameBoard_(String(e.parameter.game || '')));
  if (e && e.parameter && e.parameter.api === 'bus') return json_(busArrivals_(String(e.parameter.stops || '')));
  if (e && e.parameter && e.parameter.api === 'weather') return json_(weather_());
  const page = (e && e.parameter && e.parameter.page) || 'status';
  if (page === 'admin') {
    if (!isAdmin_()) return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">관리 권한이 없습니다.</p>');
    return HtmlService.createTemplateFromFile('Admin').evaluate().setTitle(CONFIG.TITLE + ' 관리')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  const tpl = HtmlService.createTemplateFromFile('Status');
  tpl.token = (e && e.parameter && e.parameter.t) || '';
  return tpl.evaluate().setTitle('내 작품 상태').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ======================================================================
// 하교 버스 — 스탠바이미 화면이 하교 시간에 부른다(?api=bus&stops=21348,20507).
// 서울 버스 정류소정보 API(getStationByUid)를 대신 불러 인증키를 화면에 드러내지 않는다. 키는 스크립트 속성 SEOUL_BUS_API_KEY.
// 호출 한도(개발계정 하루 1,000회)를 지키려고 평일 07:30~19:00에만 부르고 하루 상한을 둔다.
// 받은 결과는 정류장마다 하교 시간(14:50~17:10)에는 40초, 그 밖에는 3분 동안 함께 쓴다(하루 약 740회).
// 버스가 정류장에 들어온 시각을 스크립트 속성 BUS_LOG {yyyyMMdd: {"정류장|노선|방향": ["15:42", …]}}에 남겨 지난 며칠의 도착 시각을 함께 돌려준다.
// 화면의 표시 시간(content.json 의 bus.from·until, bus.allDay)을 바꾸면 여기 PEAK·OPEN 도 함께 바꾼다.
// ======================================================================
const BUS = { STOPS: ['21348', '20507', '20522', '20951'], OPEN: [7 * 60 + 30, 19 * 60], PEAK: [14 * 60 + 50, 17 * 60 + 10], TTL_PEAK: 40, TTL_OFF: 180,
  DAY_MAX: 900, KEEP_DAYS: 10, SHOW_DAYS: 3,
  // 정류장마다 실시간 차량 위치를 함께 받을 노선(버스위치정보 getBusPosByRtid 의 노선 ID). 한도는 도착 정보와 따로 하루 1,000회
  POS: { '21348': '114900004', '20507': '119900011' } };
const BUS_ENDPOINT = 'http://ws.bus.go.kr/api/rest/stationinfo/getStationByUid';
const BUS_POS_ENDPOINT = 'http://ws.bus.go.kr/api/rest/buspos/getBusPosByRtid';

function busArrivals_(stopsParam) {
  const ids = String(stopsParam || '').split(',').filter((s, i, a) => BUS.STOPS.indexOf(s) >= 0 && a.indexOf(s) === i).slice(0, 3);
  if (!ids.length) return { ok: false, error: '정류장 오류' };
  const d = now_();
  const min = Number(fmt_(d, 'H')) * 60 + Number(fmt_(d, 'm'));
  if (Number(fmt_(d, 'u')) > 5 || min < BUS.OPEN[0] || min >= BUS.OPEN[1]) return { ok: false, closed: true };
  const ttl = min >= BUS.PEAK[0] && min < BUS.PEAK[1] ? BUS.TTL_PEAK : BUS.TTL_OFF;
  const key = prop_('SEOUL_BUS_API_KEY');
  if (!key) return { ok: false, error: '인증키 없음' };
  const cache = CacheService.getScriptCache();
  const stops = {};
  ids.forEach((id) => {
    stops[id] = busStop_(id, key, cache, ttl);
    if (BUS.POS[id]) stops[id] = Object.assign({}, stops[id], { pos: busPos_(BUS.POS[id], key, cache, ttl) });   // 함께 쓰는 값은 건드리지 않고 덧붙인다
  });
  return { ok: true, now: Date.now(), stops: stops, log: busLog_(ids) };
}

// 정류장 한 곳: 함께 쓰는 시간(ttl) 안에 받은 결과가 있으면 그것을, 없으면 새로 받는다. 실패하면 마지막으로 받은 결과(10분 이내)를 준다
function busStop_(id, key, cache, ttl) {
  const hit = cache.get('bus:' + id);
  if (hit) return JSON.parse(hit);
  const last = () => { const v = cache.get('busl:' + id); return v ? JSON.parse(v) : { at: 0, buses: [], error: '받지 못함' }; };
  const dayKey = 'busn:' + fmt_(now_(), 'yyyyMMdd');
  const used = Number(cache.get(dayKey) || 0);
  if (used >= BUS.DAY_MAX) return last();
  cache.put(dayKey, String(used + 1), 21600);
  let items;
  try {
    const kp = key.indexOf('%') >= 0 ? key : encodeURIComponent(key);
    const res = UrlFetchApp.fetch(BUS_ENDPOINT + '?serviceKey=' + kp + '&arsId=' + id + '&resultType=json', { muteHttpExceptions: true });
    const data = JSON.parse(res.getContentText());
    const code = String(data.msgHeader && data.msgHeader.headerCd);
    if (code !== '0' && code !== '4') throw new Error('코드 ' + code);   // 4: 결과 없음(운행 종료 등)
    const list = (data.msgBody && data.msgBody.itemList) || [];
    items = Array.isArray(list) ? list : [list];
  } catch (err) {
    return last();
  }
  const out = { at: Date.now(), buses: items.map(busItem_) };
  busDetect_(id, out, cache);
  const text = JSON.stringify(out);
  cache.put('bus:' + id, text, ttl);
  cache.put('busl:' + id, text, 600);
  return out;
}

// 노선 한 개의 운행 차량 위치 [{lat, lon, ord(몇 번째 구간), stop(정류장에 서 있으면 1)}]. 받지 못하면 빈 목록
function busPos_(routeId, key, cache, ttl) {
  const hit = cache.get('busq:' + routeId);
  if (hit) return JSON.parse(hit);
  const dayKey = 'busqn:' + fmt_(now_(), 'yyyyMMdd');
  const used = Number(cache.get(dayKey) || 0);
  if (used >= BUS.DAY_MAX) return [];
  cache.put(dayKey, String(used + 1), 21600);
  let out = [];
  try {
    const kp = key.indexOf('%') >= 0 ? key : encodeURIComponent(key);
    const res = UrlFetchApp.fetch(BUS_POS_ENDPOINT + '?serviceKey=' + kp + '&busRouteId=' + routeId + '&resultType=json', { muteHttpExceptions: true });
    const data = JSON.parse(res.getContentText());
    const list = (data.msgBody && data.msgBody.itemList) || [];
    out = (Array.isArray(list) ? list : [list]).map((it) => ({ lat: Number(it.gpsY), lon: Number(it.gpsX), ord: Number(it.sectOrd), stop: Number(it.stopFlag) || 0 }))
      .filter((b) => b.lat > 30 && b.lon > 120);
  } catch (err) {
    return [];
  }
  cache.put('busq:' + routeId, JSON.stringify(out), ttl);
  return out;
}

// 원본 한 건 → 화면용. 남은 초는 traTime 이 0보다 클 때만 쓴다(arrmsgSec 는 초가 아니라 문구다)
function busItem_(it) {
  const txt = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const hasTime = (m) => /\d+\s*(분|초)|\[\d+번째\s*전\]/.test(m);
  const pick = (a, b) => { a = txt(a); b = txt(b); return b && hasTime(b) && !hasTime(a) ? b : (a || b); };
  const sec = (t, m) => { const n = Number(t); return /운행종료|출발대기/.test(m) || !(n > 0) ? null : n; };
  const m1 = pick(it.arrmsg1, it.arrmsgSec1);
  const m2 = pick(it.arrmsg2, it.arrmsgSec2);
  const away = /\[(\d+)번째\s*전\]/.exec(m1);
  const last = txt(it.lastTm);
  return { route: txt(it.rtNm || it.busRouteAbrv), dir: txt(it.adirection), next: txt(it.nxtStn),
    msg1: m1, sec1: sec(it.traTime1, m1), away: away ? Number(away[1]) : null,
    msg2: m2, sec2: sec(it.traTime2, m2), term: Number(it.term) || null,
    ord1: Number(it.sectOrd1) || null, ord2: Number(it.sectOrd2) || null,   // 도착 예정 차가 지금 있는 구간 번호(위치 정보의 ord 와 짝지어 지도 위 버스에 남은 시간을 붙인다)
    last: /^\d{4}$/.test(last) ? last.slice(0, 2) + ':' + last.slice(2) : '' };
}

// 도착 기록: 직전에 받은 남은 시간이 150초 이하였는데 이번에 크게 늘었거나 사라졌으면, 그 사이에 버스가 들어온 것으로 본다.
// 도착 시각은 직전 조회 시각 + 직전 남은 초(지금 시각을 넘지 않게). 같은 노선의 3분 안 기록은 한 번으로 친다
function busDetect_(id, cur, cache) {
  const prevText = cache.get('busp:' + id);
  const state = {};
  cur.buses.forEach((b) => { state[b.route + '|' + b.dir] = b.sec1; });
  cache.put('busp:' + id, JSON.stringify({ at: cur.at, sec: state }), 600);
  if (!prevText) return;
  const prev = JSON.parse(prevText);
  if (cur.at - prev.at > 180000) return;
  const arrived = [];
  Object.keys(prev.sec).forEach((k) => {
    const was = prev.sec[k];
    const is = state[k];
    if (was == null || was > 150) return;
    if (is == null || is > was + 120) arrived.push({ k: id + '|' + k, at: Math.min(cur.at, prev.at + was * 1000) });
  });
  if (!arrived.length) return;
  withLock_(() => {
    const all = JSON.parse(prop_('BUS_LOG') || '{}');
    const today = fmt_(now_(), 'yyyyMMdd');
    Object.keys(all).forEach((d) => { if (dayDiff_(d, today) > BUS.KEEP_DAYS) delete all[d]; });
    const day = all[today] = all[today] || {};
    arrived.forEach((a) => {
      const list = day[a.k] = day[a.k] || [];
      const hm = fmt_(new Date(a.at), 'HH:mm');
      const lastHm = list[list.length - 1];
      const mins = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
      if (lastHm && mins(hm) - mins(lastHm) < 3) return;
      list.push(hm);
    });
    setProp_('BUS_LOG', JSON.stringify(all));
  });
}

// 남겨 둔 날들의 도착 시각. {정류장: {"노선|방향": [{d: 'yyyyMMdd', t: ['15:42', …]}, …]}} 최근 날짜가 앞
function busLog_(ids) {
  const all = JSON.parse(prop_('BUS_LOG') || '{}');
  const days = Object.keys(all).sort().reverse();   // 남겨 둔 날 전부(열흘). 화면이 최근 며칠과 지난주 같은 요일을 골라 쓴다
  const out = {};
  ids.forEach((id) => {
    const per = out[id] = {};
    days.forEach((d) => {
      Object.keys(all[d]).forEach((k) => {
        if (k.indexOf(id + '|') !== 0) return;
        const name = k.slice(id.length + 1);
        (per[name] = per[name] || []).push({ d: d, t: all[d][k] });
      });
    });
  });
  return out;
}

// ======================================================================
// 날씨 — 기상청 API허브의 동네예보(초단기실황·단기예보)를 대신 불러 화면용으로 정리한다(?api=weather).
// 인증키는 스크립트 속성 KMA_AUTH_KEY. 결과는 20분 동안 함께 쓴다(단기예보는 3시간마다 발표된다).
// 돌려주는 모양: {ok, at, cur: {temp, code, wind}, hourly: [{d, h, temp, pop, code, wind}], daily: [{d, code, max, min, pop}]}
// code 는 화면이 쓰는 날씨 코드(WMO): 0 맑음 · 2 구름 많음 · 3 흐림 · 61 비 · 80 소나기 · 71 눈 · 75 많은 눈 · 95 뇌우
// ======================================================================
const KMA = { BASE: 'https://apihub.kma.go.kr/api/typ02/openApi/VilageFcstInfoService_2.0/', NX: 59, NY: 125, TTL: 1200, ISSUES: [2, 5, 8, 11, 14, 17, 20, 23] };

function weather_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('wx');
  if (hit) return JSON.parse(hit);
  const key = prop_('KMA_AUTH_KEY');
  if (!key) return { ok: false, error: '인증키 없음' };
  const now = now_();
  const day = (d) => fmt_(d, 'yyyyMMdd');
  // 단기예보: 발표 15분 뒤부터 그 회차를 쓴다. 오늘 02시 발표분도 함께 받아 오늘의 최저·최고 기온과 지나간 시각을 채운다
  const t = new Date(now.getTime() - 15 * 60000);
  const hour = Number(fmt_(t, 'H'));
  const issue = KMA.ISSUES.filter((h) => h <= hour).pop();
  const base = issue == null ? { date: day(new Date(t.getTime() - 86400000)), time: '2300' } : { date: day(t), time: (issue < 10 ? '0' : '') + issue + '00' };
  const obs = new Date(now.getTime() - 20 * 60000);
  const q = (fn, date, time, rows) => KMA.BASE + fn + '?pageNo=1&numOfRows=' + rows + '&dataType=JSON&base_date=' + date + '&base_time=' + time +
    '&nx=' + KMA.NX + '&ny=' + KMA.NY + '&authKey=' + encodeURIComponent(key);
  const urls = [q('getVilageFcst', base.date, base.time, 1500), q('getUltraSrtNcst', day(obs), fmt_(obs, 'HH') + '00', 20)];
  if (issue != null && issue > 2) urls.push(q('getVilageFcst', day(t), '0200', 400));
  let res;
  try {
    res = UrlFetchApp.fetchAll(urls.map((u) => ({ url: u, muteHttpExceptions: true }))).map(kmaItems_);
  } catch (err) {
    return { ok: false, error: '기상청 연결 실패' };
  }
  if (!res[0].length) return { ok: false, error: '예보 없음' };
  const out = kmaBuild_(res[0], res[1], res[2] || [], day(now));
  out.at = Date.now();
  out.base = base.date + base.time;
  cache.put('wx', JSON.stringify(out), KMA.TTL);
  return out;
}
function kmaItems_(r) {
  try {
    const d = JSON.parse(r.getContentText());
    const body = d.response && d.response.body;
    const it = body && body.items && body.items.item;
    return Array.isArray(it) ? it : [];
  } catch (err) {
    return [];
  }
}
// 하늘 상태(SKY)와 강수 형태(PTY)를 날씨 코드로. 시간당 적설이 1cm 이상이면 많은 눈
function kmaCode_(v) {
  const pty = Number(v.PTY || 0);
  if (pty === 3 || pty === 7) return (parseFloat(v.SNO) || 0) >= 1 ? 75 : 71;
  if (pty === 4) return 80;
  if (pty > 0) return 61;
  const sky = Number(v.SKY || 0);
  return sky >= 4 ? 3 : sky === 3 ? 2 : 0;
}
function kmaBuild_(latest, obsItems, early, today) {
  const slots = {};
  const days = {};
  const put = (it) => {
    if (it.category === 'TMN' || it.category === 'TMX') { (days[it.fcstDate] = days[it.fcstDate] || {})[it.category] = Number(it.fcstValue); return; }
    const k = it.fcstDate + it.fcstTime;
    (slots[k] = slots[k] || { d: it.fcstDate, h: Number(it.fcstTime.slice(0, 2)) })[it.category] = it.fcstValue;
  };
  early.forEach(put);    // 오늘 02시 발표분을 먼저 넣고
  latest.forEach(put);   // 최신 발표분으로 덮어쓴다
  const hourly = Object.keys(slots).sort().map((k) => {
    const v = slots[k];
    return { d: v.d, h: v.h, temp: Number(v.TMP), pop: Number(v.POP), code: kmaCode_(v), wind: Number(v.WSD) };
  }).filter((x) => !isNaN(x.temp));
  const rank = (c) => (c >= 71 && c <= 77 ? 4 : c >= 95 ? 5 : c === 61 || c === 80 ? 3 : c === 3 ? 2 : c === 2 ? 1 : 0);
  const daily = [];
  hourly.forEach((x) => {
    let d = daily[daily.length - 1];
    if (!d || d.d !== x.d) { d = { d: x.d, code: 0, max: -99, min: 99, pop: 0, n: 0 }; daily.push(d); }
    d.n++;
    d.max = Math.max(d.max, x.temp);
    d.min = Math.min(d.min, x.temp);
    if (!isNaN(x.pop)) d.pop = Math.max(d.pop, x.pop);
    if (x.h >= 6 && x.h <= 21 && rank(x.code) > rank(d.code)) d.code = x.code;   // 낮 시간의 가장 궂은 날씨를 그날의 날씨로
  });
  daily.forEach((d) => {
    const t = days[d.d] || {};
    if (t.TMX != null) d.max = t.TMX;
    if (t.TMN != null) d.min = t.TMN;
  });
  const obs = {};
  obsItems.forEach((it) => { obs[it.category] = it.obsrValue; });
  const near = hourly.filter((x) => x.d === today)[0] || hourly[0] || {};
  const k = fmt_(now_(), 'H');
  const nowSlot = hourly.filter((x) => x.d === today && x.h === Number(k))[0] || near;
  const pty = Number(obs.PTY || 0);
  const cur = obs.T1H == null ? null : { temp: Number(obs.T1H), wind: Number(obs.WSD),
    code: pty === 3 || pty === 7 ? 71 : pty > 0 ? 61 : (nowSlot.code >= 61 ? 3 : nowSlot.code || 0) };
  return { ok: true, source: '기상청', cur: cur, hourly: hourly, daily: daily.filter((d) => d.n >= 8 || d.d === today).map((d) => ({ d: d.d, code: d.code, max: d.max, min: d.min, pop: d.pop })) };
}

// ======================================================================
// 급식 메뉴 투표 — 스탠바이미 화면(메뉴 터치)과 휴대폰(site/vote.html)이 부른다.
// 이름·이메일은 받지 않는다. 기기마다 무작위 번호(dev)를 만들어 그 해시로만 중복을 막는다.
//   휴대폰: 같은 기기·같은 날·같은 메뉴는 6시간 안에 한 번  ·  화면: 누른 만큼 센다(화면이 1초씩 모아 n으로 보낸다, 한 번에 30까지)
//   전체: 분당 요청 제한 없음(PER_MIN 0). 수업에서 30명이 동시에 누르도록 2026-12-01 해제. 다시 걸려면 PER_MIN에 숫자를 넣는다
// 집계는 스크립트 속성 MEAL_VOTES {yyyyMMdd: {메뉴: 수}}에 두고 3주 지난 날은 지운다. 시트 '급식투표'에는 기록만 남긴다.
// ======================================================================
const VOTE = { BACK: 6, AHEAD: 14, KEEP: 21, MAX_DISHES: 24, PHONE_TTL: 21600, SCREEN_MAX: 30, PER_MIN: 0 };
const V_COLS = ['시각', '날짜', '메뉴', '출처', '기기'];

function doPost(e) {
  let body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ ok: false, error: '형식 오류' }); }
  if (body && body.api === 'vote') return json_(mealVote_(body));
  if (body && body.api === 'game') return json_(gameScore_(body));
  if (body && body.api === 'gamename') return json_(gameName_(body));
  return json_({ ok: false, error: '알 수 없는 요청' });
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function hash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8)
    .map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('').slice(0, 16);
}
function dayDiff_(a, b) {
  const t = (k) => Date.UTC(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8));
  return Math.round((t(b) - t(a)) / 86400000);
}

function mealVote_(b) {
  const date = String(b.date || '');
  const dish = clean_(b.dish, 40);
  const dev = String(b.dev || '');
  const src = b.src === 'screen' ? 'screen' : 'phone';
  if (!/^\d{8}$/.test(date) || !dish || !/^[A-Za-z0-9_-]{8,64}$/.test(dev)) return { ok: false, error: '형식 오류' };
  const today = fmt_(now_(), 'yyyyMMdd');
  const diff = dayDiff_(today, date);
  if (diff < -VOTE.BACK || diff > VOTE.AHEAD) return { ok: false, error: '투표할 수 없는 날짜입니다' };
  const cache = CacheService.getScriptCache();
  if (VOTE.PER_MIN > 0) {   // 0이면 분당 제한을 두지 않는다
    const minute = 'mvm:' + fmt_(now_(), 'yyyyMMddHHmm');
    const used = Number(cache.get(minute) || 0);
    if (used >= VOTE.PER_MIN) return { ok: false, retry: true, error: '잠시 뒤 다시 눌러 주세요' };
    cache.put(minute, String(used + 1), 120);
  }
  const who = hash_(dev);
  const n = src === 'screen' ? Math.min(VOTE.SCREEN_MAX, Math.max(1, Math.floor(Number(b.n)) || 1)) : 1;
  if (src === 'phone') {
    const gate = 'mvp:' + who + ':' + date + ':' + hash_(dish);
    if (cache.get(gate)) return { ok: true, dup: true, counts: dayVotes_(date) };
    cache.put(gate, '1', VOTE.PHONE_TTL);
  }
  return withLock_(() => {
    const all = JSON.parse(prop_('MEAL_VOTES') || '{}');
    Object.keys(all).forEach((d) => { if (dayDiff_(d, today) > VOTE.KEEP) delete all[d]; });
    const day = all[date] = all[date] || {};
    if (!(dish in day) && Object.keys(day).length >= VOTE.MAX_DISHES) return { ok: false, error: '이 날은 더 받을 수 없습니다' };
    day[dish] = (day[dish] || 0) + n;
    setProp_('MEAL_VOTES', JSON.stringify(all));
    const sh = ensureSheet_(ss_(), '급식투표', V_COLS);
    const row = [iso_(now_()), date, sheetValue_(dish), src === 'screen' ? '화면' : '휴대폰', who.slice(0, 8)];
    sh.getRange(sh.getLastRow() + 1, 1, n, row.length).setValues(Array.from({ length: n }, () => row));   // 역대 집계가 한 줄을 한 표로 센다
    cache.remove('mvj');
    return { ok: true, counts: day };
  });
}

function dayVotes_(date) { return (JSON.parse(prop_('MEAL_VOTES') || '{}'))[date] || {}; }

// 역대 인기 메뉴: 시트 '급식투표'의 모든 기록을 메뉴 열쇠로 합친다(표기가 달라도 같은 음식은 한 메뉴: 친환경칼슘기장밥 = 칼슘기장밥).
// 화면은 열쇠(k)만 보여 주고, 실제 식단에 있는 메뉴인지 화면 쪽에서 한 번 더 거른다(아무 이름이나 보내도 TV 에 나오지 않게).
// 열쇠 규칙은 site/meal-icons.js 의 norm 과 같다. 1분 동안 캐시한다
const VOTE_TEST = ['연결 시험'];   // 배포 때 연결 시험으로 남은 기록은 세지 않는다
function dishKey_(name) {
  let s = String(name || '').trim();
  s = s.replace(/_[가-힣A-Za-z]+$/, '').replace(/\([^)]*\)/g, '').replace(/(?:\d{1,2}\.)+$/, '');
  s = s.replace(/^(친환경|유기농|무농약|수제|국내산)\s*/, '')
    .replace(/&(?:[가-힣A-Za-z]*(?:소스|양념장|드레싱|초장|케찹|케첩|머스터드|마요|간장)|[가-힣]*[DS])$/, '').replace(/[\s·]/g, '');
  return s === '섞박지' ? '석박지' : s;
}
function bestVotes_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('mvbest');
  if (hit) return JSON.parse(hit);
  const out = { total: 0, list: [] };
  const sh = ss_().getSheetByName('급식투표');
  if (sh && sh.getLastRow() > 1) {
    const by = {};
    sh.getRange(2, 1, sh.getLastRow() - 1, V_COLS.length).getValues().forEach((r) => {
      const dish = String(r[2] || '').replace(/^'/, '');
      if (!dish || VOTE_TEST.indexOf(dish) >= 0 || /[=<>]|https?:/.test(dish)) return;
      const k = dishKey_(dish);
      if (!k || k.length > 30) return;
      by[k] = (by[k] || 0) + 1;
      out.total++;
    });
    out.list = Object.keys(by).map((k) => ({ k: k, n: by[k] })).sort((a, b) => b.n - a.n || (a.k < b.k ? -1 : 1)).slice(0, 40);
  }
  cache.put('mvbest', JSON.stringify(out), 60);
  return out;
}

// 어제부터 앞으로의 날짜별 집계와 역대 인기 메뉴(best). 화면 두 대가 1분마다 부르므로 20초 동안 캐시한다
function mealVotes_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('mvj');
  if (hit) return JSON.parse(hit);
  const today = fmt_(now_(), 'yyyyMMdd');
  const all = JSON.parse(prop_('MEAL_VOTES') || '{}');
  const days = {};
  Object.keys(all).forEach((d) => { if (dayDiff_(today, d) >= -VOTE.BACK) days[d] = all[d]; });
  const out = { ok: true, at: iso_(now_()), days: days, best: bestVotes_() };
  cache.put('mvj', JSON.stringify(out), 20);
  return out;
}

// ======================================================================
// 게임 명예의 전당 — 화면 안 게임(site/games/<게임>/)이 끝날 때 점수를 보낸다. 순위(TOP 10) 안이면 일회용 코드를 돌려주고,
// 화면은 그 코드를 담은 QR을 띄운다. 학생은 휴대폰(site/games/name.html)으로 닉네임을 적는다(15분 안, 한 번만).
// 이름·연락처는 받지 않는다. 닉네임은 금칙어를 거르고 바로 올린다. 관리 화면에서 기록을 숨길 수 있다.
// 순위 밖 점수는 시트에 남기지 않고 판 수만 센다(스크립트 속성 GAME_PLAYS). 순위는 30초 동안 캐시한다.
// ======================================================================
const GAMES = { mole: { title: 'DG다 잡기 챌린지', max: 400 } };
const GAME = { TOP: 10, CLAIM_MIN: 15, NAME_MAX: 8, PER_MIN: 60, DEV_GAP: 15 };
const G_COLS = ['시각', '게임', '점수', '닉네임', '상태', '코드', '기기'];
// 비교하기 전에 띄어쓰기·숫자·기호를 지우고 소문자로 바꾼다(시1발, ㅅ ㅂ 같은 변형)
const NICK_BAN = ['시발', '씨발', '씨빨', '시빨', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '븅신', '좆', 'ㅈ같', '존나', 'ㅈㄴ', '지랄', 'ㅈㄹ', '개새', '새끼', 'ㅅㄲ',
  '미친', 'ㅁㅊ', '꺼져', '닥쳐', '죽어', '뒤져', '엿먹', '느금', '니애미', '느그', '애미', '애비', '섹스', '야동', '자지', '보지', '창녀', '걸레', '장애인',
  '틀딱', '한남', '한녀', '일베', '메갈', 'fuck', 'shit', 'bitch', 'sex', 'porn', 'nigger', 'admin', '관리자', '선생님', '교장', '교감'];

function gameRows_() {
  const sh = ss_().getSheetByName('게임기록');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, G_COLS.length).getValues().map((r, i) => ({
    row: i + 2, at: r[0], t: new Date(r[0]).getTime() || 0, game: String(r[1]), score: Number(r[2]) || 0, name: String(r[3] || '').replace(/^'/, ''), state: String(r[4] || ''), code: String(r[5] || ''),
  }));
}
// 높은 점수 순, 같은 점수는 먼저 낸 기록이 앞. 닉네임을 적지 않은 기록은 순위에 넣지 않는다(화면에 빈 칸으로 남고 자리만 차지한다).
// 닉네임을 적으면 그때 순위에 들어간다
function gameRank_(rows, game) {
  return rows.filter((r) => r.game === game && r.state !== '숨김' && r.name)
    .sort((a, b) => b.score - a.score || a.t - b.t);
}
function gameBoardOf_(rows, game) {
  return gameRank_(rows, game).slice(0, GAME.TOP).map((r) => ({ n: r.name, s: r.score, d: r.at ? fmt_(new Date(r.at), 'M/d') : '' }));
}
function gameBoard_(game) {
  if (!GAMES[game]) return { ok: false, error: '알 수 없는 게임입니다' };
  const cache = CacheService.getScriptCache();
  const hit = cache.get('mgb:' + game);
  if (hit) return JSON.parse(hit);
  const plays = JSON.parse(prop_('GAME_PLAYS') || '{}');
  const out = { ok: true, game: game, title: GAMES[game].title, top: gameBoardOf_(gameRows_(), game), plays: plays[game] || 0 };
  cache.put('mgb:' + game, JSON.stringify(out), 30);
  return out;
}

function gameScore_(b) {
  const game = String(b.game || ''), dev = String(b.dev || '');
  const g = GAMES[game];
  const score = Math.floor(Number(b.score));
  if (!g || !(score >= 0 && score <= g.max) || !/^[A-Za-z0-9_-]{8,64}$/.test(dev)) return { ok: false, error: '형식 오류' };
  const cache = CacheService.getScriptCache();
  const minute = 'mgm:' + fmt_(now_(), 'yyyyMMddHHmm');
  const used = Number(cache.get(minute) || 0);
  if (used >= GAME.PER_MIN) return { ok: false, error: '잠시 뒤 다시 시도해 주세요' };
  cache.put(minute, String(used + 1), 120);
  const who = hash_(dev);
  // 한 판은 30초 넘게 걸리므로 같은 기기에서 15초 안에 다시 온 점수는 같은 판으로 본다
  if (cache.get('mgd:' + who)) return { ok: false, error: '방금 보낸 기록이 있습니다' };
  cache.put('mgd:' + who, '1', GAME.DEV_GAP);
  return withLock_(() => {
    const plays = JSON.parse(prop_('GAME_PLAYS') || '{}');
    plays[game] = (plays[game] || 0) + 1;
    setProp_('GAME_PLAYS', JSON.stringify(plays));
    const rows = gameRows_();
    const rank = 1 + gameRank_(rows, game).filter((r) => r.score >= score).length;
    const out = { ok: true, game: game, score: score, rank: rank, top: score > 0 && rank <= GAME.TOP, plays: plays[game] };
    if (out.top) {
      const code = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
      const sh = ensureSheet_(ss_(), '게임기록', G_COLS);
      sh.appendRow([iso_(now_()), game, score, '', '', hash_(code), who.slice(0, 8)]);
      out.code = code;
      rows.push({ row: sh.getLastRow(), at: iso_(now_()), t: now_().getTime(), game: game, score: score, name: '', state: '', code: hash_(code) });
    }
    out.board = gameBoardOf_(rows, game);
    cache.remove('mgb:' + game);
    return out;
  });
}

function cleanNick_(v) {
  const s = String(v == null ? '' : v).normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) return { error: '닉네임을 적어 주세요' };
  if (Array.from(s).length > GAME.NAME_MAX) return { error: '닉네임은 ' + GAME.NAME_MAX + '글자까지입니다' };
  if (!/^[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9 _.~!♥★-]+$/.test(s)) return { error: '한글·영어·숫자로 적어 주세요' };
  const flat = s.toLowerCase().replace(/[^가-힣ㄱ-ㅎㅏ-ㅣa-z]/g, '');
  if (NICK_BAN.some((w) => flat.indexOf(w) >= 0)) return { error: '쓸 수 없는 말이 들어 있습니다. 다른 닉네임을 적어 주세요' };
  return { name: s };
}
function gameName_(b) {
  const code = String(b.code || '');
  if (!/^[0-9a-f]{16}$/.test(code)) return { ok: false, error: '형식 오류' };
  const nick = cleanNick_(b.name);
  if (nick.error) return { ok: false, error: nick.error };
  return withLock_(() => {
    const rows = gameRows_();
    const r = rows.filter((x) => x.code === hash_(code))[0];
    if (!r) return { ok: false, error: '기록을 찾지 못했습니다' };
    if (r.name) return { ok: false, error: '이미 닉네임을 적은 기록입니다' };
    if (now_() - new Date(r.at) > GAME.CLAIM_MIN * 60000) return { ok: false, error: '닉네임을 적을 수 있는 시간(' + GAME.CLAIM_MIN + '분)이 지났습니다' };
    ss_().getSheetByName('게임기록').getRange(r.row, 4).setValue(sheetValue_(nick.name));
    r.name = nick.name;
    CacheService.getScriptCache().remove('mgb:' + r.game);
    const rank = 1 + gameRank_(rows, r.game).indexOf(r);
    return { ok: true, game: r.game, title: GAMES[r.game] ? GAMES[r.game].title : r.game, name: nick.name, score: r.score, rank: rank, board: gameBoardOf_(rows, r.game) };
  });
}

function rowByToken_(token) {
  if (!token || String(token).length < 20) return null;
  return table_('작품', P_COLS).rows.filter((r) => r['토큰'] === token)[0] || null;
}

function statusData(token) {
  const r = rowByToken_(token);
  if (!r) return null;
  const idx = site_('projects/index.json');
  const e = idx ? (idx.projects || []).filter((x) => x.id === r.id)[0] : null;
  const img = (k) => (e && e.images && e.images[k] ? CONFIG.SITE + '/' + e.images[k] : '');
  return {
    title: r['작품명'], maker: r['제작자 표시명'], status: r['상태'], explain: TEXT.status[r['상태']] || '',
    problems: String(r['문제'] || '').split('\n').filter(Boolean), editUrl: r['수정 링크'],
    canConfirm: r['상태'] === S.WAIT_MAKER, wide: img('wide'), mobile: img('mobile'),
    previewA: e ? CONFIG.SITE + '/?screen=a&embed=1&only=' + encodeURIComponent(r.id) : '',
    previewB: e ? CONFIG.SITE + '/?screen=b&embed=1&only=' + encodeURIComponent(r.id) : '',
    short: r['상태'] === S.LIVE ? r['짧은 주소'] : '', nextSync: nextSyncText_(),
  };
}

function makerConfirm(token) {
  return withLock_(() => {
    const t = table_('작품', P_COLS);
    const r = t.rows.filter((x) => x['토큰'] === token)[0];
    if (!r || r['상태'] !== S.WAIT_MAKER) return statusData(token);
    r['제작자 확인'] = true;
    r['상태'] = S.WAIT_TEACHER;
    r['갱신 시각'] = now_();
    t.save(r);
    addRequest_('제작자 확인', r.id, r['작품명'], RS.NEW, '');
    return statusData(token);
  });
}

// ======================================================================
// 관리 화면 — 같은 웹 앱 주소에 ?page=admin 을 붙여 연다.
// 웹 앱은 '나로 실행'이므로, 로그인한 사람이 스크립트 주인(또는 ADMIN_EMAILS)인지 함수마다 다시 확인한다.
// 학생이 상태 화면에서 관리 함수를 직접 불러도 여기서 막힌다.
// ======================================================================
function isAdmin_() {
  const me = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!me) return false;
  const owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  const extra = String(prop_('ADMIN_EMAILS') || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
  return me === owner || extra.indexOf(me) >= 0;
}
function requireAdmin_() { if (!isAdmin_()) throw new Error('관리 권한이 없습니다.'); }

function adminData() {
  requireAdmin_();
  try { ensureFormItems_(); } catch (e) { Logger.log('설문 문항 갱신 실패: ' + e); }
  const idx = site_('projects/index.json') || { projects: [] };
  const live = site_('content.json') || {};
  const map = {};
  idx.projects.forEach((e) => { map[e.id] = e; });
  let requested = null;
  try { requested = readRepoJson_('projects/control.json').data; } catch (err) { requested = { error: String(err) }; }
  let newsControl = { entries: {} }, newsSource = { items: [] }, newsError = '';
  try {
    newsControl = readRepoJson_('projects/news-control.json').data;
    newsSource = readRepoJson_('projects/news.json').data;
  } catch (err) { newsError = String(err); }
  const newsEntries = newsControl.entries || {};
  const newsById = {};
  (newsSource.items || []).concat(live.news || []).forEach((n) => { if (!newsById[n.id]) newsById[n.id] = n; });
  Object.keys(newsEntries).forEach((id) => { if (!newsById[id]) newsById[id] = { id: id, title: newsEntries[id].label || id, summary: '' }; });
  const t = table_('작품', P_COLS);
  const requestRows = table_('요청', R_COLS).rows;
  return {
    site: CONFIG.SITE, nextSync: nextSyncText_(), sheetUrl: ss_().getUrl(),
    formUrl: prop_('FORM_ID') ? FormApp.openById(prop_('FORM_ID')).getPublishedUrl() : '',
    control: {
      requested: requested,
      live: { mode: live.mode, notice: live.notice, noticeUntil: live.noticeUntil, showcase: (live.showcase || {}).now || null,
        requestId: live.controlRequestId || '', version: live.version },
    },
    published: (live.projects || []).map((p) => ({ id: p.id, no: p.no, title: p.title })),
    news: {
      requestId: newsControl.requestId || '', liveRequestId: live.newsControlRequestId || '', error: newsError,
      items: Object.keys(newsById).map((id) => {
        const n = newsById[id], edit = newsEntries[id] || {};
        const pending = requestRows.filter((q) => q['작품 id'] === id && q['종류'] === '뉴스 수정 요청' && q['상태'] !== RS.DONE).slice(-1)[0];
        return { id: id, title: edit.title !== undefined ? edit.title : n.title,
          summary: edit.summary !== undefined ? edit.summary : (n.summary || ''), source: n.source || '', date: n.date || '',
          hidden: edit.hidden === true, request: pending ? pending['내용'] : '', link: n.link || '' };
      }),
    },
    projects: t.rows.filter((r) => r.id).map((r) => {
      const e = map[r.id] || {};
      return {
        id: r.id, no: r['번호'], status: r['상태'], title: r['작품명'], maker: r['제작자 표시명'], makerType: r['제작자 구분'] || '',
        email: r['제작자 이메일'],
        url: r['실행 주소'], short: r['짧은 주소'], teacher: r['교사'], makerConfirmed: r['제작자 확인'] === true,
        held: r['보류'] === true, pinUntil: r['기간 고정'] ? toRegistry_(r).pinUntil : '', check: r['검사'],
        problems: String(r['문제'] || '').split('\n').filter(Boolean), changed: !!e.changedAfterApproval,
        thumb: e.images && e.images.wide ? CONFIG.SITE + '/' + e.images.wide : '',
        previewA: CONFIG.SITE + '/?screen=a&embed=1&only=' + encodeURIComponent(r.id),
        previewB: CONFIG.SITE + '/?screen=b&embed=1&only=' + encodeURIComponent(r.id),
      };
    }),
    requests: requestRows.slice(-30).reverse().map((q) => ({
      id: q['요청 ID'], at: q['시각'] ? fmt_(new Date(q['시각']), 'MM/dd HH:mm') : '', type: q['종류'], project: q['작품 id'],
      text: q['내용'], status: q['상태'], note: q['비고'],
    })),
  };
}

// 관리 화면: 명예의 전당 기록(게임마다 위에서 30개)과 숨기기·보이기
function adminGames() {
  requireAdmin_();
  const rows = gameRows_();
  return Object.keys(GAMES).map((g) => ({
    game: g, title: GAMES[g].title,
    rows: rows.filter((r) => r.game === g && r.name).sort((a, b) => b.score - a.score || a.t - b.t).slice(0, 30)   // 닉네임 없는 기록은 화면에 나오지 않으므로 여기서도 뺀다
      .map((r) => ({ row: r.row, name: r.name, score: r.score, hidden: r.state === '숨김', at: r.at ? fmt_(new Date(r.at), 'MM/dd HH:mm') : '' })),
  }));
}
function adminGameHide(row, hidden) {
  requireAdmin_();
  return withLock_(() => {
    const sh = ss_().getSheetByName('게임기록');
    row = Number(row);
    if (!sh || !(row >= 2 && row <= sh.getLastRow())) throw new Error('기록을 찾지 못했습니다');
    sh.getRange(row, 5).setValue(hidden ? '숨김' : '');
    CacheService.getScriptCache().remove('mgb:' + sh.getRange(row, 2).getValues()[0][0]);
    return hidden ? '숨겼습니다. 30초 안에 화면에서 빠집니다.' : '다시 보이게 했습니다.';
  });
}

function editRow_(id, fn, reqType, reqText) {
  const t = table_('작품', P_COLS);
  const r = t.rows.filter((x) => x.id === id)[0];
  if (!r) throw new Error('작품을 찾지 못했습니다: ' + id);
  fn(r);
  r['갱신 시각'] = now_();
  t.save(r);
  if (reqType) addRequest_(reqType, id, reqText || r['작품명'], RS.NEW, '');
  return r;
}

function adminApprove(id) {
  requireAdmin_();
  return withLock_(() => {
    editRow_(id, (r) => {
      r['교사'] = 'approved';
      r['승인 시각'] = now_();
      if (r['상태'] === S.WAIT_TEACHER || r['상태'] === S.HIDDEN) r['상태'] = S.WAIT_PUBLISH;
    }, '게시 승인');
    return '승인했습니다. ' + nextSyncText_() + '에 반영합니다. 바로 반영하려면 「지금 반영」을 누릅니다.';
  });
}

function adminHide(id) {
  requireAdmin_();
  return withLock_(() => {
    const r = editRow_(id, (x) => { x['교사'] = 'hidden'; x['상태'] = S.HIDDEN; });
    const syncId = patchRegistry_(id, { teacher: 'hidden' }, '긴급 숨김');
    if (syncId) {
      r['동기화 ID'] = syncId;
      table_('작품', P_COLS).save(r);
    }
    addRequest_('숨김', id, r['작품명'], syncId ? RS.DOING : RS.DONE, syncId ? '바로 반영' : '아직 GitHub에 올라가지 않은 작품', syncId);
    return '숨겼습니다. 1~2분 안에 화면에서 내려갑니다.';
  });
}

function adminRequestChanges(id, message) {
  requireAdmin_();
  const msg = clean_(message, 500, true);
  if (!msg) throw new Error('요청 내용을 적어 주세요.');
  return withLock_(() => {
    const r = editRow_(id, (x) => { x['상태'] = S.CHANGE_REQ; });
    addRequest_('수정 요청', id, msg, RS.DOING, '제작자에게 메일 보냄');
    mail_(r, 'teacherChange', { message: msg });
    return '제작자에게 수정 요청을 보냈습니다.';
  });
}

function adminPin(id, dateStr) {
  requireAdmin_();
  const d = String(dateStr || '').slice(0, 10);
  if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('날짜는 2026-11-06 처럼 적습니다.');
  return withLock_(() => {
    editRow_(id, (r) => { r['기간 고정'] = d; }, '기간 고정', d ? d + '까지 추천' : '고정 해제');
    return (d ? d + '까지 추천 작품으로 고정합니다. ' : '고정을 해제합니다. ') + nextSyncText_() + '에 반영합니다.';
  });
}

function adminHold(id, on) {
  requireAdmin_();
  return withLock_(() => {
    editRow_(id, (r) => { r['보류'] = !!on; }, on ? '' : '보류 해제');
    const reqs = table_('요청', R_COLS);
    reqs.rows.forEach((q) => {
      if (q['작품 id'] !== id) return;
      if (on && q['상태'] === RS.NEW) { q['상태'] = RS.HOLD; q['비고'] = '교사가 보류'; reqs.save(q); }
      if (!on && q['상태'] === RS.HOLD && q['비고'] === '교사가 보류') { q['상태'] = RS.NEW; q['비고'] = ''; reqs.save(q); }
    });
    return on ? '보류했습니다. 이 작품의 변경은 보류를 풀 때까지 반영하지 않습니다.' : '보류를 풀었습니다.';
  });
}

function adminStop(on) {
  requireAdmin_();
  return withLock_(() => {
    const rid = setControl_({ mode: on ? 'stop' : 'normal' }, on ? '긴급 정지' : '정지 해제');
    addRequest_(on ? '긴급 정지' : '정지 해제', '', '', RS.DOING, '바로 반영', rid);
    return on ? '긴급 정지를 요청했습니다. 1~2분 안에 두 화면이 정지 화면으로 바뀝니다.' : '정지를 해제했습니다.';
  });
}

function adminNotice(text, until) {
  requireAdmin_();
  const msg = clean_(text, 120);
  const u = String(until || '').trim();
  return withLock_(() => {
    const rid = setControl_({ notice: msg, noticeUntil: u ? iso_(new Date(u)) : '' }, msg ? '공지' : '공지 내림');
    addRequest_(msg ? '공지' : '공지 내림', '', msg, RS.DOING, '바로 반영', rid);
    return msg ? '공지를 올렸습니다.' : '공지를 내렸습니다.';
  });
}

function adminShowcase(id) {
  requireAdmin_();
  return withLock_(() => {
    const rid = setControl_({ showcase: id ? { project: String(id) } : null }, id ? 'B 화면 시연' : 'B 화면 복귀');
    addRequest_(id ? 'B 실행' : 'B 복귀', id || '', '', RS.DOING, '바로 반영', rid);
    return id ? 'B 화면에서 실행합니다. 학생이 체험 중이면 체험이 끝난 뒤 열립니다.' : 'B 화면을 기본 화면으로 돌립니다.';
  });
}

function adminSyncNow() {
  requireAdmin_();
  return withLock_(() => {
    const r = syncRegistry_('지금 반영');
    return r.changed ? 'GitHub에 보냈습니다. 검사가 필요한 작품은 몇 분 더 걸립니다.' : '새로 보낼 변경이 없습니다. 같은 내용의 기존 배포 여부를 확인합니다.';
  });
}

// 뉴스 숨김과 교사의 문구 수정은 RSS 재수집과 별도로 보관한다.
// 수정 요청 메모는 자동 집필이 아니라 대기 기록이며, 문구를 직접 고친 뒤 배포 확인으로 닫는다.
function newsId_(id) {
  const value = String(id || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(value) || ['__proto__', 'constructor', 'prototype'].indexOf(value) >= 0) throw new Error('뉴스 번호가 올바르지 않습니다.');
  return value;
}

function setNewsControl_(id, patch, why, source) {
  const requestId = rid_('n');
  updateRepoJson_('projects/news-control.json', (c) => {
    const entries = c.entries || (c.entries = {});
    const before = entries[id] || {};
    const label = source ? { label: source.title || id } : {};
    entries[id] = Object.assign({}, label, before, patch, { updatedAt: iso_(now_()) });
    if (patch.request === null) delete entries[id].request;
    c.requestId = requestId;
    c.updatedAt = iso_(now_());
  }, '뉴스 관리: ' + why);
  return requestId;
}

function adminNewsHide(id, hidden) {
  requireAdmin_();
  const key = newsId_(id);
  return withLock_(() => {
    const source = (readRepoJson_('projects/news.json').data.items || []).filter((n) => n.id === key)[0];
    const requestId = setNewsControl_(key, { hidden: !!hidden }, hidden ? '숨김' : '숨김 해제', source);
    addRequest_(hidden ? '뉴스 숨김' : '뉴스 숨김 해제', key, '', RS.DOING, '화면 배포 대기', requestId);
    return hidden ? '뉴스 숨김을 요청했습니다. 다시 수집해도 숨김을 유지합니다.' : '뉴스 숨김을 해제했습니다. 수집 목록에 남아 있는 기사는 다시 표시합니다.';
  });
}

function adminNewsEdit(id, title, summary) {
  requireAdmin_();
  const key = newsId_(id), headline = clean_(title, 180), body = clean_(summary, 500);
  if (!headline) throw new Error('뉴스 제목을 적어 주세요.');
  return withLock_(() => {
    const requestId = setNewsControl_(key, { title: headline, summary: body, request: null }, '문구 수정');
    const reqs = table_('요청', R_COLS);
    reqs.rows.forEach((q) => {
      if (q['작품 id'] !== key || q['종류'] !== '뉴스 수정 요청' || q['상태'] === RS.DONE) return;
      q['상태'] = RS.DOING;
      q['반영 확인 값'] = requestId;
      q['비고'] = '문구 수정 · 화면 배포 대기';
      reqs.save(q);
    });
    addRequest_('뉴스 문구 수정', key, headline, RS.DOING, '화면 배포 대기', requestId);
    return '고친 제목과 요약을 보냈습니다. 화면 배포 뒤 반영 완료로 바뀝니다.';
  });
}

function adminNewsRequest(id, message) {
  requireAdmin_();
  const key = newsId_(id), text = clean_(message, 500, true);
  if (!text) throw new Error('수정할 내용을 적어 주세요.');
  return withLock_(() => {
    // 교사의 요청 메모는 비공개 시트에만 둔다. 공개 저장소에는 게시 문구만 보낸다.
    addRequest_('뉴스 수정 요청', key, text, RS.NEW, '수정 요청 기록 · 문구 수정으로 반영');
    return '수정 요청을 기록했습니다. 해당 뉴스의 「문구 수정」으로 고치면 배포까지 추적합니다.';
  });
}

// ======================================================================
// 요청 기록
// ======================================================================
function addRequest_(type, projectId, text, status, note, checkValue) {
  table_('요청', R_COLS).add({
    '요청 ID': rid_('r'), '시각': now_(), '종류': type, '작품 id': projectId || '', '내용': text || '', '상태': status,
    '처리 시각': status === RS.NEW ? '' : now_(), '반영 확인 값': checkValue || '', '비고': note || '',
  });
}

function closeRequests_(projectId, types, note) {
  const reqs = table_('요청', R_COLS);
  reqs.rows.forEach((q) => {
    if (q['작품 id'] !== projectId || types.indexOf(q['종류']) < 0 || q['상태'] === RS.DONE) return;
    q['상태'] = RS.DONE;
    q['처리 시각'] = now_();
    q['비고'] = note;
    reqs.save(q);
  });
}

// ======================================================================
// 메일
// ======================================================================
// Deploy.gs(배포 때 자동 생성)가 없으면 스크립트 속성과 현재 배포 주소를 사용한다
function deployed_(key) { return typeof DEPLOY !== 'undefined' && DEPLOY[key] ? DEPLOY[key] : ''; }
function webappUrl_() { return prop_('WEBAPP_URL') || deployed_('STATUS_URL') || ScriptApp.getService().getUrl() || ''; }
// 관리 화면은 스크립트 주인만 열 수 있는 테스트 배포(/dev) 주소를 쓴다
// ======================================================================
// 학사일정 행사 — 나이스에 없는 학교 행사를 관리 화면에서 넣고 지운다.
// projects/schedule-extra.json 에 쓰면 편성(build_projects.py)이 나이스 일정과 합쳐 화면(A 목록·B 달력)에 낸다. 끝난 행사는 저절로 빠진다.
// 엑셀에서 복사한 내용·.xlsx 파일(관리 화면이 칸을 탭으로 이어 보낸다)·한 줄짜리 글을 모두 같은 해석기로 푼다. 넣은 일정은 고치거나 지울 수 있다.
// ======================================================================
const SX_PATH = 'projects/schedule-extra.json';

// 한 줄에 행사 하나. 날짜가 없는 줄은 건너뛴다(표 머리줄 포함).
//   11/13 컴퓨팅 사고력 페스티벌 · 11/11~11/12 AI·SW교육의 날 · 11/11, 11/12 : AI·SW교육의 날 · 11월 23일(월)~27일(금) 기말고사 3학년
//   2026-12-01⇥2026-12-02⇥학년말 행사⇥1·2학년⇥휴업 (엑셀 칸: 시작일·끝일·이름·학년·휴업)
// 연도가 없으면 오늘에서 두 달 전부터 열 달 뒤 사이가 되는 해로 고른다. 학년(3학년, 1·2학년)과 휴업 표시는 이름에서 떼어 낸다.
function parseSchoolEvents_(text, today) {
  const t0 = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10));
  const iso = (y, m, d) => {
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    const v = new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
    return +v.slice(5, 7) === m && +v.slice(8, 10) === d ? v : '';
  };
  const year = (m, d) => {
    const y = +today.slice(0, 4);
    for (const c of [y, y + 1, y - 1]) {
      const v = iso(c, m, d);
      const diff = v ? (Date.parse(v) - t0) / 864e5 : NaN;
      if (diff >= -60 && diff <= 305) return c;
    }
    return y;
  };
  const DATE = /(?:(\d{4})\s*(?:[-./]|년)\s*)?(\d{1,2})\s*(?:[-./]|월)\s*(\d{1,2})(?!\d)\s*일?\.?(?:\s*\(\s*[월화수목금토일]\s*\))?/g;
  const SHORT = /^\s*(?:~|–|부터)\s*(\d{1,2})\s*일?(?:\s*\(\s*[월화수목금토일]\s*\))?(?![\d./\-월])/;
  const out = [], skipped = [];
  String(text || '').replace(/\r/g, '').split('\n').forEach((raw) => {
    const line = raw.replace(/([A-Za-z0-9])\s*쩜\s*([A-Za-z0-9])/g, '$1·$2');
    if (!line.trim()) return;
    const cells = line.split('\t').map((c) => c.trim());
    const dates = [];
    cells.forEach((cell, ci) => {
      let m;
      DATE.lastIndex = 0;
      while ((m = DATE.exec(cell))) {
        const mo = +m[2], d = +m[3];
        const y = m[1] ? +m[1] : year(mo, d);
        const v = iso(y, mo, d);
        if (!v) continue;
        const after = cell.slice(m.index + m[0].length);
        const before = dates.length && dates[dates.length - 1].cell === ci ? cell.slice(dates[dates.length - 1].end, m.index) : '';
        dates.push({ v: v, cell: ci, start: m.index, end: m.index + m[0].length, range: /~|–|부터/.test(before) });
        const sh = SHORT.exec(after);   // 11/23~27 처럼 끝 날짜에 일만 쓴 경우
        if (sh) {
          let e = iso(y, mo, +sh[1]);
          if (e && e < v) e = iso(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, +sh[1]);
          if (e) dates.push({ v: e, cell: ci, start: m.index, end: m.index + m[0].length + sh[0].length, range: true });
          DATE.lastIndex = m.index + m[0].length + sh[0].length;
        }
      }
    });
    if (!dates.length) {
      if (!/날짜|일자|행사|일정|시작|종료/.test(line)) skipped.push(clean_(line.replace(/\t/g, ' '), 60));
      return;
    }
    // 이름·학년·휴업: 날짜를 지운 나머지에서 찾는다
    let grades = '', holiday = false;
    const rest = cells.map((cell, ci) => {
      let c = cell;
      const cut = Array.from(c, () => false);   // 날짜가 차지한 글자를 표시해 한 번에 지운다(겹쳐도 안전)
      dates.filter((x) => x.cell === ci).forEach((x) => { for (let i = x.start; i < x.end && i < cut.length; i++) cut[i] = true; });
      c = Array.from(c).map((ch, i) => (cut[i] ? ' ' : ch)).join('');
      c = c.replace(/(?:^|\s|\()((?:[1-3]\s*[,·・및/]\s*)*[1-3])\s*학년\s*\)?/g, (all, g) => { grades = g.replace(/\s*[,・및/]\s*|\s*·\s*/g, '·') + '학년'; return ' '; });
      c = c.replace(/전\s*학년|전체\s*학년/g, ' ');
      if (/^\s*(휴업|휴교|휴무|휴일|Y|O|예)\s*$/i.test(c)) { if (ci > 0) { holiday = true; return ''; } }
      return c.replace(/[~–:|,]+/g, ' ').replace(/\s+/g, ' ').trim();
    }).filter((c) => /[가-힣A-Za-z]/.test(c));
    const name = clean_(rest[0] || '', 40);
    if (/휴업|휴교/.test(name)) holiday = true;
    if (!name) { skipped.push(clean_(line.replace(/\t/g, ' '), 60)); return; }
    // 날짜 둘이 ~ 로 이어지거나 서로 다른 칸(시작일·끝일)이면 기간, 쉼표로 나열하면 이어진 날끼리 묶는다
    const vs = dates.map((x) => x.v);
    const isRange = dates.length === 2 && (dates[1].range || dates[0].cell !== dates[1].cell);
    let spans = [];
    if (isRange) spans = [[vs[0] <= vs[1] ? vs[0] : vs[1], vs[0] <= vs[1] ? vs[1] : vs[0]]];
    else {
      Array.from(new Set(vs)).sort().forEach((v) => {
        const last = spans[spans.length - 1];
        if (last && (Date.parse(v) - Date.parse(last[1])) / 864e5 === 1) last[1] = v; else spans.push([v, v]);
      });
    }
    spans.forEach((sp) => out.push({ name: name, start: sp[0], end: sp[1], grades: grades, holiday: holiday }));
  });
  return { events: out.slice(0, 100), skipped: skipped.slice(0, 30) };
}

function schoolEvent_(e) {
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
  const name = clean_(e && e.name, 40), start = String((e && e.start) || ''), end = String((e && e.end) || start);
  if (!name || !ok(start) || !ok(end) || end < start || (Date.parse(end) - Date.parse(start)) / 864e5 > 60) return null;
  return { name: name, start: start, end: end, grades: clean_(e.grades, 20), holiday: !!e.holiday };
}
const sxKey_ = (e) => e.start + '|' + e.end + '|' + e.name;

function adminSchoolEvents() {
  requireAdmin_();
  const today = fmt_(now_(), 'yyyy-MM-dd');
  return (readRepoJson_(SX_PATH).data.events || []).filter((e) => e.end >= today).map((e) => Object.assign({ key: sxKey_(e) }, e));
}

// 붙여 넣은 글을 행사로 풀어 미리 보여 준다(저장하지 않는다)
function adminSchoolEventsPreview(text) {
  requireAdmin_();
  return parseSchoolEvents_(String(text || '').slice(0, 20000), fmt_(now_(), 'yyyy-MM-dd'));
}

function adminSchoolEventsAdd(list) {
  requireAdmin_();
  const add = (Array.isArray(list) ? list : []).slice(0, 100).map(schoolEvent_).filter(Boolean);
  if (!add.length) throw new Error('넣을 행사가 없습니다. 날짜와 행사 이름을 확인해 주세요.');
  return withLock_(() => {
    let added = 0;
    const today = fmt_(now_(), 'yyyy-MM-dd');
    updateRepoJson_(SX_PATH, (c) => {
      added = 0;
      const keep = (c.events || []).filter((e) => e.end >= today);   // 끝난 행사는 정리한다
      add.forEach((a) => { if (!keep.some((e) => sxKey_(e) === sxKey_(a))) { keep.push(a); added++; } });
      keep.sort((x, y) => (x.start + x.end).localeCompare(y.start + y.end));
      c.events = keep;
    }, '학사일정 행사 추가 (관리 화면) ' + add.length + '건');
    addRequest_('학사일정 행사 추가', '', add.map((a) => a.start.slice(5) + ' ' + a.name).join(', ').slice(0, 300), RS.DONE, 'GitHub 반영 · 화면은 1~2분 뒤');
    return added ? '일정 ' + added + '건을 추가했습니다. 1~2분 안에 화면 학사일정에 나옵니다.' : '이미 들어 있는 일정입니다.';
  });
}

// 이미 넣은 행사의 날짜·이름·학년·휴업을 고친다. key 는 고치기 전의 '시작|끝|이름'
function adminSchoolEventsUpdate(key, ev) {
  requireAdmin_();
  const k = String(key || ''), next = schoolEvent_(ev);
  if (!next) throw new Error('날짜와 행사 이름을 확인해 주세요. 끝 날짜는 시작 날짜와 같거나 뒤여야 합니다.');
  return withLock_(() => {
    let found = false, clash = false;
    updateRepoJson_(SX_PATH, (c) => {
      found = false;
      clash = false;
      const list = c.events || [];
      const i = list.findIndex((e) => sxKey_(e) === k);
      if (i < 0) return;
      found = true;
      if (sxKey_(next) !== k && list.some((e) => sxKey_(e) === sxKey_(next))) { clash = true; return; }
      list[i] = next;
      list.sort((x, y) => (x.start + x.end).localeCompare(y.start + y.end));
      c.events = list;
    }, '학사일정 행사 수정 (관리 화면)');
    if (!found) return '고칠 일정을 찾지 못했습니다. 새로 고친 뒤 다시 해 주세요.';
    if (clash) return '같은 날짜에 같은 이름의 일정이 이미 있습니다.';
    addRequest_('학사일정 행사 수정', '', (k + ' → ' + sxKey_(next)).slice(0, 300), RS.DONE, 'GitHub 반영 · 화면은 1~2분 뒤');
    return '「' + next.name + '」 일정을 고쳤습니다. 1~2분 안에 화면에 반영됩니다.';
  });
}

function adminSchoolEventsRemove(key) {
  requireAdmin_();
  const k = String(key || '');
  return withLock_(() => {
    let removed = '';
    updateRepoJson_(SX_PATH, (c) => {
      removed = '';
      c.events = (c.events || []).filter((e) => { if (sxKey_(e) === k) { removed = e.name; return false; } return true; });
    }, '학사일정 행사 삭제 (관리 화면)');
    if (!removed) return '이미 지워진 행사입니다.';
    addRequest_('학사일정 행사 삭제', '', k, RS.DONE, 'GitHub 반영 · 화면은 1~2분 뒤');
    return '「' + removed + '」를 지웠습니다. 1~2분 안에 화면에서 빠집니다.';
  });
}

function adminUrl_() { return prop_('ADMIN_URL') || deployed_('ADMIN_URL') || (webappUrl_() ? webappUrl_() + '?page=admin' : ''); }

function statusUrl_(r) {
  const base = webappUrl_();
  return base ? base + '?t=' + encodeURIComponent(r['토큰']) : '';
}

function mail_(r, kind, extra) {
  const to = String(r['제작자 이메일'] || '').trim();
  if (!to || !TEXT.mail[kind]) return;
  const m = TEXT.mail[kind](r, extra || {}, statusUrl_(r));
  MailApp.sendEmail({ to: to, subject: '[' + CONFIG.TITLE + '] ' + m.subject, htmlBody: m.html, name: CONFIG.TITLE });
}

function mailHtml_(paras, button, link2) {
  return '<div style="font-family:sans-serif;font-size:15px;line-height:1.6;color:#222;max-width:560px">' +
    paras.filter(Boolean).map((p) => (p.charAt(0) === '<' ? p : '<p>' + p + '</p>')).join('') +
    (button && button.href ? '<p><a href="' + esc_(button.href) + '" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">' + esc_(button.label) + '</a></p>' : '') +
    (link2 && link2.href ? '<p><a href="' + esc_(link2.href) + '">' + esc_(link2.label) + '</a></p>' : '') +
    '<p style="color:#888;font-size:13px">이 메일은 ' + esc_(CONFIG.TITLE) + ' 작품 등록 시스템이 자동으로 보냈습니다.</p></div>';
}

function title_(r) { return '「' + esc_(r['작품명']) + '」'; }

function list_(items) { return items.length ? '<ul>' + items.map((x) => '<li>' + esc_(x) + '</li>').join('') + '</ul>' : ''; }

// 학생이 읽는 설문·상태·메일 문구는 이 한곳에만 둔다. 솔라 프로4가 집필했다(2026-10-30). 고칠 때도 여기만 고친다.
// 작품명 바로 뒤에는 조사를 붙이지 않는다. 작품명마다 받침이 달라 을/를, 이/가가 맞지 않으므로 「작품명」 작품을처럼 쓴다.
const TEXT = {
  formDesc: '학교 스탠바이미 화면에서 소개하고 체험할 웹앱을 등록하는 설문입니다. 이미 배포된 웹앱 주소가 필요합니다. ' +
    '제출 뒤 평일 하루 세 번 자동 검사가 진행되며, 시각은 7시 30분, 12시, 15시 30분 무렵입니다. 검사 결과는 메일로 안내합니다. ' +
    '작품명, 제작자 표시명, 소개, 작품 화면 캡처는 학교 화면과 공개 웹페이지에 표시됩니다. 이메일은 결과 안내에만 사용하며 공개되지 않습니다.',
  formDone: '접수가 완료되었습니다. 접수 확인 메일을 발송하였으며, 제출한 내용 수정은 메일 안의 「작품 정보 고치기」로 진행합니다.',
  consent: '작품명, 제작자 표시명, 소개, 작품 화면 캡처가 학교 화면과 공개 웹페이지에 표시되는 것에 동의합니다.',
  status: {
    '접수': '접수가 완료되었습니다. 다음 정기 처리 때 자동 검사가 시작됩니다.',
    '검사 대기': '자동 검사 차례를 기다리는 중입니다. 검사가 끝나면 메일로 안내합니다.',
    '보완 필요': '자동 검사에서 고칠 점이 나왔습니다. 아래 목록의 내용을 고친 뒤 「작품 정보 고치기」로 다시 제출합니다.',
    '제작자 확인 대기': '자동 검사가 끝났습니다. 학교 화면에 나올 모습을 확인한 뒤 「확인했습니다」를 누릅니다.',
    '교사 검토 대기': '선생님 검토를 기다리는 중입니다.',
    '게시 대기': '선생님 승인이 완료되었습니다. 다음 정기 처리 때 학교 화면에 게시됩니다.',
    '수정 요청': '선생님이 수정을 요청하였습니다. 메일로 보낸 요청 내용을 확인한 뒤 「작품 정보 고치기」로 다시 제출합니다.',
    '게시 중': '학교 화면에 게시 중입니다.',
    '숨김': '게시가 중지되었습니다. 궁금한 점은 선생님께 문의합니다.',
  },
  mail: {
    received: (r, x, link) => ({
      subject: '작품 접수: ' + r['작품명'],
      html: mailHtml_([title_(r) + ' 작품 접수가 완료되었습니다. 다음 정기 처리(' + esc_(nextSyncText_()) + ') 때 자동 검사가 시작되며, 검사 결과는 메일로 안내합니다.'],
        { href: link, label: '내 작품 상태 보기' }, { href: r['수정 링크'], label: '작품 정보 고치기' }),
    }),
    edited: (r, x, link) => ({
      subject: '작품 수정 접수: ' + r['작품명'],
      html: mailHtml_([title_(r) + ' 작품의 고친 내용 접수가 완료되었습니다. 다시 검사한 뒤 결과를 안내합니다. 고친 작품은 제작자 확인과 선생님 승인을 다시 거친 뒤 게시됩니다.'],
        { href: link, label: '내 작품 상태 보기' }),
    }),
    invalid: (r, x) => ({
      subject: '작품 등록 보완 필요: ' + (r['작품명'] || '이름 없음'),
      html: mailHtml_(['입력한 내용에 고칠 점이 있어 자동 검사를 시작하지 못했습니다.', list_(x.problems || [])],
        { href: r['수정 링크'], label: '작품 정보 고치기' }),
    }),
    checkFail: (r, x, link) => ({
      subject: '자동 검사 결과 보완 필요: ' + r['작품명'],
      html: mailHtml_([title_(r) + ' 작품의 자동 검사에서 고칠 점이 나왔습니다.', list_(x.problems || []), '고친 뒤 「작품 정보 고치기」로 다시 제출하면 다시 검사합니다.'],
        { href: r['수정 링크'], label: '작품 정보 고치기' }, { href: link, label: '내 작품 상태 보기' }),
    }),
    askConfirm: (r, x, link) => ({
      subject: '확인 요청: ' + r['작품명'],
      html: mailHtml_([title_(r) + ' 작품의 자동 검사가 끝났습니다. 학교 화면에 나올 모습을 확인한 뒤 「확인했습니다」를 누르면 선생님이 검토합니다.',
        (x.notes || []).length ? '참고: ' + list_(x.notes) : ''], { href: link, label: '화면 확인하기' }),
    }),
    teacherChange: (r, x, link) => ({
      subject: '선생님의 수정 요청: ' + r['작품명'],
      html: mailHtml_([title_(r) + ' 작품에 대한 선생님의 수정 요청을 전달합니다.', '<blockquote style="border-left:3px solid #ccc;margin:0;padding:4px 12px">' + esc_(x.message).replace(/\n/g, '<br>') + '</blockquote>',
        '고친 뒤 「작품 정보 고치기」로 다시 제출합니다.'], { href: r['수정 링크'], label: '작품 정보 고치기' }, { href: link, label: '내 작품 상태 보기' }),
    }),
    published: (r, x, link) => ({
      subject: '게시 시작: ' + r['작품명'],
      html: mailHtml_([title_(r) + ' 작품이 학교 화면에 게시되었습니다.' +
        (x.short ? ' 휴대폰으로 체험할 수 있는 짧은 주소는 <b>' + esc_(x.short) + '</b>입니다.' : '')],
        { href: link, label: '내 작품 상태 보기' }),
    }),
    changed: (r, x, link) => ({
      subject: '작품 변경 확인: ' + r['작품명'],
      html: mailHtml_(['선생님 승인 뒤 ' + title_(r) + ' 작품의 화면이 바뀐 것을 자동 검사가 확인하였습니다. 학교 화면의 소개와 실제 작품이 다를 수 있어 선생님이 다시 확인합니다. 제작자가 따로 할 일은 없습니다.'],
        { href: link, label: '내 작품 상태 보기' }),
    }),
  },
};

// ======================================================================
// 도구
// ======================================================================
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function setProp_(k, v) { PropertiesService.getScriptProperties().setProperty(k, v); }
function ss_() { return SpreadsheetApp.openById(prop_('SHEET_ID')); }
function now_() { return new Date(); }
function fmt_(d, f) { return Utilities.formatDate(d, CONFIG.TZ, f); }
function iso_(d) { return fmt_(d instanceof Date ? d : new Date(d), "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function rid_(kind) {
  // 같은 밀리초에 연속 요청이 와도 순서를 알 수 있도록 잠금 안에서 단조 증가시킨다.
  const previous = Number(prop_('LAST_REQUEST_MS') || 0);
  const ms = Math.max(now_().getTime(), previous + 1);
  setProp_('LAST_REQUEST_MS', String(ms));
  return fmt_(new Date(ms), 'yyyyMMdd-HHmmss') + String(ms % 1000).padStart(3, '0') + '-' + kind + Utilities.getUuid().slice(0, 4);
}
function esc_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// 이 앱의 관리 시트에는 수식을 사용하지 않는다. Google Sheets는 =, +, -, @로 시작하는 문자열을
// 수식으로 해석할 수 있으므로, 모든 쓰기 경로에서 문자로 저장한다.
function sheetValue_(value) { return typeof value === 'string' && /^[=+\-@]/.test(value) ? "'" + value : value; }

function neutralizeSheetFormulas_() {
  let count = 0;
  ['작품', '요청', '급식투표', '게임기록'].forEach((name) => {
    const sh = ss_().getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    const formulas = sh.getDataRange().getFormulas();
    formulas.slice(1).forEach((row, i) => row.forEach((formula, j) => {
      if (!formula) return;
      sh.getRange(i + 2, j + 1).setValue(sheetValue_(formula));
      count++;
    }));
  });
  return count;
}

function nextSyncText_() {
  const d = now_();
  for (let add = 0; add < 8; add++) {
    const day = new Date(d.getTime() + add * 86400000);
    const dow = Number(fmt_(day, 'u'));
    if (dow >= 6) continue;
    for (let i = 0; i < CONFIG.SYNC_TIMES.length; i++) {
      const hm = CONFIG.SYNC_TIMES[i];
      const label = (add === 0 ? '오늘' : fmt_(day, 'M월 d일')) + ' ' + hm[0] + '시' + (hm[1] ? ' ' + hm[1] + '분' : '') + ' 무렵';
      if (add > 0) return label;
      const nowMin = Number(fmt_(d, 'H')) * 60 + Number(fmt_(d, 'm'));
      if (hm[0] * 60 + hm[1] > nowMin) return label;
    }
  }
  return '다음 평일';
}

// 시트를 머리글 이름으로 읽고 쓴다. 열 순서를 바꿔도 동작한다.
function table_(name, cols) {
  const sh = ss_().getSheetByName(name);
  const range = sh.getDataRange();
  const values = range.getValues(), formulas = range.getFormulas();
  // 이전 버전에서 저장된 수식이 있더라도 계산 결과(다른 학생의 정보)를 내보내지 않는다.
  formulas.forEach((row, i) => row.forEach((formula, j) => { if (formula) values[i][j] = formula; }));
  const head = values[0];
  const rows = values.slice(1).map((v, i) => {
    const o = { _row: i + 2 };
    head.forEach((h, j) => { o[h] = v[j]; });
    return o;
  });
  const toArr = (o) => head.map((h) => sheetValue_(o[h] === undefined ? '' : o[h]));
  return {
    rows: rows,
    save: (o) => { sh.getRange(o._row, 1, 1, head.length).setValues([toArr(o)]); },
    add: (o) => { sh.appendRow(toArr(o)); o._row = sh.getLastRow(); rows.push(o); return o; },
  };
}

// GitHub 연동. 토큰은 스크립트 속성에만 둔다.
function gh_(method, path, body) {
  const token = prop_('GITHUB_TOKEN');
  if (!token) throw new Error('스크립트 속성에 GITHUB_TOKEN이 없습니다.');
  const opt = { method: method, muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const res = UrlFetchApp.fetch('https://api.github.com' + path, opt);
  const text = res.getContentText();
  return { code: res.getResponseCode(), json: text ? JSON.parse(text) : null };
}

function readRepoJson_(path) {
  const r = gh_('get', '/repos/' + CONFIG.REPO + '/contents/' + path + '?ref=main');
  if (r.code !== 200) throw new Error('GitHub 읽기 실패 ' + path + ' (' + r.code + ')');
  const text = Utilities.newBlob(Utilities.base64Decode(String(r.json.content).replace(/\n/g, ''))).getDataAsString('UTF-8');
  return { sha: r.json.sha, data: JSON.parse(text) };
}

// 읽고 고쳐서 쓴다. 그 사이 다른 커밋이 끼어들면(sha 불일치) 다시 읽어서 고친다.
function updateRepoJson_(path, mutate, message) {
  for (let i = 0; i < 3; i++) {
    const cur = readRepoJson_(path);
    const before = JSON.stringify(cur.data);
    mutate(cur.data);
    if (JSON.stringify(cur.data) === before) return false;
    const content = Utilities.base64Encode(JSON.stringify(cur.data, null, 2) + '\n', Utilities.Charset.UTF_8);
    const w = gh_('put', '/repos/' + CONFIG.REPO + '/contents/' + path, { message: message, content: content, sha: cur.sha, branch: 'main' });
    if (w.code === 200 || w.code === 201) return true;
    if (w.code !== 409 && w.code !== 422) throw new Error('GitHub 쓰기 실패 ' + path + ' (' + w.code + ')');
    Utilities.sleep(1500 * (i + 1));
  }
  throw new Error('GitHub 쓰기가 계속 충돌합니다: ' + path);
}

function site_(path) {
  const res = UrlFetchApp.fetch(CONFIG.SITE + '/' + path + '?t=' + Date.now(), { muteHttpExceptions: true });
  return res.getResponseCode() === 200 ? JSON.parse(res.getContentText()) : null;
}
