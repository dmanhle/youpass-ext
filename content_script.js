/**
 * YouPass Content Script
 * Injected into YouPass listening review pages.
 * Handles all DOM extraction and communicates with popup via chrome.runtime messages.
 */

(() => {
    // Listen for messages from popup
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (msg.action === 'checkPage') {
            sendResponse({ isReviewPage: isReviewPage() });
        }
        if (msg.action === 'extractAll') {
            extractAll(msg.options || {}).then(data => sendResponse(data));
            return true; // keep channel open for async
        }
        if (msg.action === 'getBasicInfo') {
            sendResponse(getBasicInfo());
        }
    });

    function isReviewPage() {
        return window.location.href.includes('type=review') &&
            !!document.querySelector('audio') &&
            !!document.querySelector('[id^="paragraph-"]');
    }

    function getBasicInfo() {
        const audio = document.querySelector('audio');
        const titleEl = document.querySelector('.h6.text-black');
        const paragraphs = document.querySelectorAll('[id^="paragraph-"]');
        const questionSets = document.querySelectorAll('[id^="question-set-"]');
        return {
            isReviewPage: isReviewPage(),
            title: titleEl?.textContent?.trim() || '',
            audioUrl: audio?.src || '',
            audioDuration: audio?.duration || 0,
            paragraphCount: paragraphs.length,
            questionSetCount: questionSets.length
        };
    }

    async function extractAll(options = {}) {
        const delay = options.delay || 3000; // 3s delay between clicks
        const audio = document.querySelector('audio');
        if (!audio) return { error: 'No audio element found' };
        audio.pause();

        const result = {
            title: '',
            audioUrl: audio.src,
            audioDuration: audio.duration,
            questions: [],
            transcript: []
        };

        // Title
        const titleEl = document.querySelector('.h6.text-black');
        if (titleEl) result.title = titleEl.textContent.trim();

        // === TRANSCRIPT + TIMESTAMPS ===
        const paragraphs = document.querySelectorAll('[id^="paragraph-"]');

        for (let i = 0; i < paragraphs.length; i++) {
            const p = paragraphs[i];
            const text = p.textContent.trim();

            // Find location class
            let questionNum = null;
            const classes = p.className + ' ' + (p.querySelector('[class*="location-"]')?.className || '');
            const locMatch = classes.match(/location-(\d+)/);
            if (locMatch) questionNum = parseInt(locMatch[1]);

            // Also check parent divs for location class
            if (!questionNum) {
                let el = p;
                for (let u = 0; u < 3; u++) {
                    el = el.parentElement;
                    if (!el) break;
                    const m = el.className?.match?.(/location-(\d+)/);
                    if (m) { questionNum = parseInt(m[1]); break; }
                }
            }

            // Get timestamp via click-seek
            const sentence = p.querySelector('[id^="sentence-"]');
            let startTime = null;
            if (sentence) {
                const seekPromise = new Promise(resolve => {
                    const handler = () => resolve(audio.currentTime);
                    audio.addEventListener('seeked', handler, { once: true });
                    setTimeout(() => { audio.removeEventListener('seeked', handler); resolve(null); }, 5000);
                });
                sentence.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                startTime = await seekPromise;
                // Wait delay to avoid server blocking
                await new Promise(r => setTimeout(r, delay));
            }

            result.transcript.push({
                index: i,
                paragraphId: p.id,
                text,
                linkedQuestion: questionNum,
                startTime: startTime !== null ? Math.round(startTime * 100) / 100 : null
            });

            // Report progress
            chrome.runtime.sendMessage({
                action: 'extractProgress',
                current: i + 1,
                total: paragraphs.length,
                phase: 'transcript'
            });
        }

        // Calculate end times
        for (let i = 0; i < result.transcript.length; i++) {
            const next = result.transcript[i + 1];
            result.transcript[i].endTime = next ? next.startTime : Math.round(audio.duration * 100) / 100;
        }

        // === QUESTIONS ===
        const questionSets = document.querySelectorAll('[id^="question-set-"]');

        questionSets.forEach(qSet => {
            const setTitle = qSet.querySelector('.h6')?.textContent?.trim() || '';
            const instructionEl = qSet.querySelector('.table-type p');
            const instruction = instructionEl ? instructionEl.textContent.trim() : '';
            const mapImg = qSet.querySelector('img[src*="youpass-space"], img[alt*="Map"]');
            const mapImageUrl = mapImg ? mapImg.src : null;
            const table = qSet.querySelector('table');

            if (table) {
                // === MAP LABELING ===
                const headers = Array.from(table.querySelectorAll('thead th'))
                    .map(th => th.textContent.trim()).filter(t => t);
                const rows = table.querySelectorAll('tbody tr');

                rows.forEach(row => {
                    const qNumEl = row.querySelector('[id^="location-jumpto-"]');
                    const qNum = qNumEl ? parseInt(qNumEl.textContent.trim()) : null;
                    if (!qNum) return;

                    // Question label
                    const allPs = row.querySelectorAll('td:first-child p');
                    let qLabel = '';
                    allPs.forEach(p => {
                        const txt = p.textContent.trim();
                        if (txt && txt !== String(qNum) && !txt.includes('Nghe') && !txt.includes('Xem')) {
                            qLabel = txt;
                        }
                    });

                    // Answers from cell colors
                    let userAnswer = null, correctAnswer = null;
                    const cells = row.querySelectorAll('td');
                    for (let ci = 1; ci < cells.length; ci++) {
                        const cell = cells[ci];
                        const letter = headers[ci] || '';
                        const html = cell.innerHTML;
                        if (html.includes('#00A81E')) correctAnswer = letter;
                        if (html.includes('#FF3B30')) userAnswer = letter;
                        if (cell.querySelector('input[type="radio"]:checked') && !userAnswer) userAnswer = letter;
                    }
                    if (correctAnswer && !userAnswer) userAnswer = correctAnswer;

                    // Fallback
                    if (!correctAnswer) {
                        const m = row.textContent.match(/Đáp án[:\s]+([A-H])/i);
                        if (m) correctAnswer = m[1];
                    }

                    const linked = result.transcript.filter(t => t.linkedQuestion === qNum);
                    result.questions.push({
                        type: 'map_labeling', setTitle, instruction, mapImageUrl,
                        questionNumber: qNum, questionText: qLabel,
                        options: headers,
                        userAnswer, correctAnswer,
                        isCorrect: userAnswer === correctAnswer,
                        transcript: linked.map(t => t.text).join(' '),
                        audioStart: linked[0]?.startTime ?? null,
                        audioEnd: linked[linked.length - 1]?.endTime ?? null
                    });
                });
            } else {
                // === MCQ ===
                // Find question blocks: each has a jumpto button, question text, options, answer
                const jumptos = Array.from(qSet.querySelectorAll('[id^="location-jumpto-"]'));

                jumptos.forEach((jumpto, jIdx) => {
                    const qNum = parseInt(jumpto.textContent.trim());
                    if (!qNum) return;

                    // Find container: walk up to find block with "Đáp án"
                    let container = jumpto;
                    for (let u = 0; u < 10; u++) {
                        container = container.parentElement;
                        if (!container) break;
                        const text = container.textContent || '';
                        const hasAnswer = text.includes('Đáp án');
                        const radios = container.querySelectorAll('input[type="radio"]');
                        // Make sure this container is specific to THIS question
                        const otherJumptos = container.querySelectorAll('[id^="location-jumpto-"]');
                        if (hasAnswer && radios.length >= 2 && otherJumptos.length === 1) break;
                    }
                    if (!container) return;

                    // Question text - find the bold/prominent text near question number
                    let questionText = '';
                    // Look for spans/divs with the question stem near the jumpto
                    const jumptoParent = jumpto.closest('[class*="flex"]');
                    if (jumptoParent) {
                        const parent = jumptoParent.parentElement;
                        if (parent) {
                            for (const child of parent.children) {
                                if (child.contains(jumpto)) continue;
                                const txt = child.textContent.trim();
                                if (txt.length > 3 && !txt.includes('Đáp án') && !txt.includes('Vị trí') &&
                                    !txt.includes('Nghe') && !txt.match(/^[A-C]\s/)) {
                                    questionText = txt;
                                    break;
                                }
                            }
                        }
                    }

                    // Options
                    const options = [];
                    const seenLetters = new Set();
                    const labels = container.querySelectorAll('label');

                    labels.forEach(label => {
                        const text = label.textContent.trim();
                        const match = text.match(/^([A-C])\s+(.+)/s);
                        if (match && !seenLetters.has(match[1])) {
                            const letter = match[1];
                            let optText = match[2].replace(/Vị trí trong bài/g, '').replace(/Xem vị trí/g, '').trim();
                            seenLetters.add(letter);

                            const html = label.innerHTML;
                            const isGreen = html.includes('#00A81E');
                            const isRed = html.includes('#FF3B30');
                            const isChecked = !!label.querySelector('input:checked');

                            options.push({
                                letter, text: optText,
                                isUserAnswer: isChecked || isRed,
                                isCorrect: isGreen
                            });
                        }
                    });

                    let correctAnswer = null, userAnswer = null;
                    options.forEach(o => {
                        if (o.isCorrect) correctAnswer = o.letter;
                        if (o.isUserAnswer) userAnswer = o.letter;
                    });

                    // Fallback from "Đáp án: X"
                    const dapAnMatch = container.textContent.match(/Đáp án[:\s]+([A-C])/);
                    if (dapAnMatch && !correctAnswer) correctAnswer = dapAnMatch[1];

                    const linked = result.transcript.filter(t => t.linkedQuestion === qNum);
                    result.questions.push({
                        type: 'mcq', setTitle, instruction,
                        questionNumber: qNum, questionText,
                        options: options.map(o => `${o.letter}. ${o.text}`),
                        userAnswer, correctAnswer,
                        isCorrect: userAnswer === correctAnswer,
                        transcript: linked.map(t => t.text).join(' '),
                        audioStart: linked[0]?.startTime ?? null,
                        audioEnd: linked[linked.length - 1]?.endTime ?? null
                    });
                });
            }
        });

        result.questions.sort((a, b) => a.questionNumber - b.questionNumber);
        return result;
    }
})();
