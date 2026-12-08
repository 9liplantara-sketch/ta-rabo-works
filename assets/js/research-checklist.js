import { stages } from '../../data/research-checklist.js';

const target = new URLSearchParams(location.search).get('student');
const endpoint = '/api/students?action=research-checklist&student=' + encodeURIComponent(target || 'me');
const auth = window.TaRaboAuth;
const notice = document.querySelector('#notice');
const scope = document.querySelector('#scope');
const retry = document.querySelector('#retry');
const print = document.querySelector('#print');
const boxes = new Map();
const pending = new Set();
let ready = false;
let editable = false;
let session = '';
let revision = 0;

function updateCount() {
  const count = Array.from(boxes.values()).filter(box => box.checked).length;
  document.querySelector('#total').textContent = count + ' / ' + boxes.size + ' 項目';
  const meter = document.querySelector('#meter');
  meter.max = boxes.size;
  meter.value = count;
  print.disabled = !ready || pending.size > 0;
}

async function save(box) {
  updateCount();
  if (!target) return;
  const version = revision;
  const done = box.checked;
  box.disabled = true;
  pending.add(box);
  updateCount();
  notice.textContent = '保存中…';
  try {
    const saved = await auth.apiFetch(endpoint, { method:'PATCH', body:JSON.stringify({ key:box.value, done }) });
    if (saved.key !== box.value || saved.done !== done) throw new Error('保存結果を確認できませんでした。');
    if (version === revision && retry.hidden && pending.size === 1) notice.textContent = '保存しました。';
  } catch {
    if (version !== revision) return;
    box.checked = !done;
    ready = false;
    boxes.forEach(input => { input.disabled = true; });
    notice.textContent = '保存を確認できませんでした。通信状況を確認し、読み直してください。';
    retry.hidden = false;
  } finally {
    if (version === revision) {
      pending.delete(box);
      box.disabled = !ready || !editable;
      retry.disabled = pending.size > 0;
      updateCount();
    }
  }
}

function render() {
  const container = document.querySelector('#stages');
  for (const [index, stage] of stages.entries()) {
    const section = document.createElement('section');
    // Titles and instructions below are fixed editorial content from data/research-checklist.js.
    section.innerHTML = '<h2><span class="stageno">' + String(index + 1).padStart(2, '0') +
      '</span>' + stage.title + '</h2><p class="goal">' + stage.goal + '</p><ul></ul>';
    const list = section.querySelector('ul');
    for (const [key, title, criterion] of stage.tasks) {
      const item = document.createElement('li');
      item.innerHTML = '<label><input type="checkbox" disabled><span><b>' + title + '</b><small>' +
        criterion + '</small></span></label>';
      const box = item.querySelector('input');
      box.value = key;
      box.addEventListener('change', () => save(box));
      boxes.set(key, box);
      list.append(item);
    }
    if (stage.note) {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = stage.note;
      section.append(note);
    }
    container.append(section);
  }
}

const nameLine = document.querySelector('#paper-name');
const blankName = nameLine.textContent;
async function load() {
  const version = ++revision;
  ready = false;
  editable = false;
  session = auth?.getSessionToken() || '';
  pending.clear();
  retry.hidden = true;
  retry.disabled = false;
  nameLine.textContent = blankName;
  scope.textContent = target ? '学生別チェックリスト' : '記入用の見本';
  boxes.forEach(box => { box.checked = false; box.disabled = true; });
  updateCount();
  if (!target) {
    ready = editable = true;
    notice.textContent = 'ここで付けたチェックは印刷用です。保存は「学生進捗」から自分のチェックリストを開いてください。';
  } else if (!session) {
    notice.textContent = '「学生進捗」でログインし、自分のカードから開いてください。';
    return;
  } else {
    notice.textContent = '進捗を読み込み中…';
    try {
      const data = await auth.apiFetch(endpoint, { cache:'no-store' });
      if (version !== revision) return;
      if (!Array.isArray(data.checked) || typeof data.editable !== 'boolean') throw new Error();
      data.checked.forEach(key => { if (boxes.has(key)) boxes.get(key).checked = true; });
      ready = true;
      editable = data.editable;
      scope.textContent = data.name + ' さんの進捗';
      nameLine.textContent = '氏名　' + data.name + '　　　　テーマ　　　　　　　　　　　　確認日　　　　　年　　　月　　　日';
      notice.textContent = editable ? 'チェックを変更すると自動で保存します。' : '教員用の閲覧画面です。学生本人がチェックを更新します。';
    } catch (error) {
      if (version !== revision) return;
      notice.textContent = error.status === 403 ? 'この学生の進捗を閲覧する権限がありません。' : '進捗を読み込めませんでした。「学生進捗」でログイン状態を確認してください。';
      retry.hidden = false;
      return;
    }
  }
  boxes.forEach(box => { box.disabled = !editable; });
  updateCount();
}

render();
print.addEventListener('click', () => window.print());
retry.addEventListener('click', load);
window.addEventListener('pageshow', event => { if (event.persisted && target) load(); });
window.addEventListener('storage', () => { if (target && session !== auth.getSessionToken()) load(); });
window.addEventListener('ta-rabo:session-invalidated', () => { if (target) load(); });
load();
