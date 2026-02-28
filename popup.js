/**
 * YouPass Transcript Manager — Simplified
 * Extract transcript from YouPass, select lines, export as .txt
 */

let transcript = []; // {index, text, startTime, endTime, linkedQuestion}
let selected = new Set();

const STORAGE_KEY = 'yp_transcript';
const STORAGE_SEL = 'yp_selected';

document.addEventListener('DOMContentLoaded', async () => {
    await loadFromStorage();
    setupButtons();
    await checkPage();
});

// === PERSISTENCE ===
async function save() {
    await chrome.storage.local.set({
        [STORAGE_KEY]: transcript,
        [STORAGE_SEL]: Array.from(selected)
    });
}

async function loadFromStorage() {
    const data = await chrome.storage.local.get([STORAGE_KEY, STORAGE_SEL]);
    if (data[STORAGE_KEY]?.length) {
        transcript = data[STORAGE_KEY];
        selected = new Set(data[STORAGE_SEL] || []);
        showTranscript();
    }
}

// === PAGE CHECK ===
async function checkPage() {
    const status = document.getElementById('pageStatus');
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.url?.includes('e-learning.youpass.vn')) {
            status.textContent = transcript.length ? '📦 Cached' : '❌ Not YouPass';
            status.className = transcript.length ? 'status ok' : 'status error';
            return;
        }
        try {
            await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
        } catch (e) { }
        const res = await chrome.tabs.sendMessage(tab.id, { action: 'getBasicInfo' });
        if (res?.isReviewPage) {
            status.textContent = '✅ Ready';
            status.className = 'status ok';
            document.getElementById('btnExtract').disabled = false;
        } else {
            status.textContent = transcript.length ? '📦 Cached' : '⚠️ Not Review';
            status.className = transcript.length ? 'status ok' : 'status error';
        }
    } catch (e) {
        status.textContent = transcript.length ? '📦 Cached' : '⚠️ Refresh';
        status.className = transcript.length ? 'status ok' : 'status error';
    }
}

// === BUTTONS ===
function setupButtons() {
    document.getElementById('btnExtract').addEventListener('click', extract);
    document.getElementById('btnExport').addEventListener('click', exportTxt);
    document.getElementById('btnSelectAll').addEventListener('click', () => {
        transcript.forEach((_, i) => selected.add(i));
        render(); save();
    });
    document.getElementById('btnDeselectAll').addEventListener('click', () => {
        selected.clear(); render(); save();
    });
}

// === EXTRACT ===
async function extract() {
    const btn = document.getElementById('btnExtract');
    const progress = document.getElementById('progressBar');
    btn.disabled = true;
    btn.textContent = '⏳ Đang extract...';
    progress.style.display = 'block';

    chrome.runtime.onMessage.addListener(function listener(msg) {
        if (msg.action === 'extractProgress') {
            const pct = Math.round((msg.current / msg.total) * 100);
            document.getElementById('progressFill').style.width = pct + '%';
            document.getElementById('progressText').textContent = `${msg.current}/${msg.total}`;
        }
    });

    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const data = await chrome.tabs.sendMessage(tab.id, {
            action: 'extractAll',
            options: { delay: parseInt(document.getElementById('extractDelay').value) || 3000 }
        });
        if (data?.error) throw new Error(data.error);
        transcript = data.transcript || [];
        selected.clear(); // all unchecked by default
        await save();
        showTranscript();
    } catch (e) {
        alert('Error: ' + e.message);
    }

    btn.disabled = false;
    btn.textContent = '🔍 Extract Transcript';
    progress.style.display = 'none';
}

function showTranscript() {
    document.getElementById('transcriptSection').style.display = 'block';
    render();
}

// === RENDER ===
function render() {
    const list = document.getElementById('transcriptList');
    list.innerHTML = transcript.map((t, i) => {
        const sel = selected.has(i) ? 'selected' : '';
        const linked = t.linkedQuestion ? 'linked' : '';
        return `<div class="t-item ${sel} ${linked}" onclick="toggle(${i})">
      <input type="checkbox" class="t-check" ${selected.has(i) ? 'checked' : ''} onclick="event.stopPropagation();toggle(${i})">
      <div class="t-text">${esc(t.text)}</div>
      <div class="t-time">${fmt(t.startTime)}</div>
    </div>`;
    }).join('');

    document.getElementById('selectedCount').textContent = `${selected.size} đã chọn`;
    document.getElementById('btnExport').disabled = selected.size === 0;
}

window.toggle = function (i) {
    if (selected.has(i)) selected.delete(i); else selected.add(i);
    render(); save();
};

// === COPY SRT ===
async function exportTxt() {
    const items = Array.from(selected).sort((a, b) => a - b).map(i => transcript[i]);
    let srt = '';
    items.forEach((t, idx) => {
        srt += `${idx + 1}\n`;
        srt += `${srtTime(t.startTime)} --> ${srtTime(t.endTime)}\n`;
        srt += `${t.text}\n\n`;
    });
    await navigator.clipboard.writeText(srt.trim());
    const btn = document.getElementById('btnExport');
    btn.textContent = '✅ Đã copy!';
    setTimeout(() => { btn.textContent = '📋 Copy SRT'; }, 2000);
}

// === UTILS ===
function fmt(s) {
    if (s == null) return '??:??';
    const m = Math.floor(s / 60), sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
}
function srtTime(s) {
    if (s == null) return '00:00:00,000';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const ms = Math.round((s % 1) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}
function esc(s) {
    return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
