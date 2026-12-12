/* Screenshot Cleaner
 * Reads the screenshots in a folder, writes their text into one running text
 * file in that same folder, and only then offers to delete the pictures.
 * Everything runs in this tab. Nothing is uploaded.
 */
(function () {
  'use strict';

  var VERSION = '2.0.0';
  var CDN = 'https://cdn.jsdelivr.net/npm/';
  var ENGINE = {
    script: CDN + 'tesseract.js@5.1.1/dist/tesseract.min.js',
    worker: CDN + 'tesseract.js@5.1.1/dist/worker.min.js',
    coreSimd: CDN + 'tesseract.js-core@5.1.1/tesseract-core-simd-lstm.wasm.js',
    corePlain: CDN + 'tesseract.js-core@5.1.1/tesseract-core-lstm.wasm.js',
    lang: CDN + '@tesseract.js-data/eng@1.0.0/4.0.0_best_int'
  };
  var NOTES_NAME = 'Screenshot notes.txt';
  var IMAGE_RE = /\.(png|jpe?g|webp)$/i;
  var MIN_TEXT_CHARS = 3;

  /* ------------------------------------------------------------------ *
   * Text cleanup and field pulling
   * ------------------------------------------------------------------ */

  function tidyLines(raw) {
    return String(raw || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(function (line) {
        return line
          .replace(/[ \t\u00a0]+/g, ' ')
          .replace(/^[\s|_~^*=+·•»«›>\-–—]+/, '')
          .replace(/[\s|_~^*=+·•]+$/, '')
          .trim();
      })
      .filter(function (line) { return line.length > 0; });
  }

  function collapse(raw) {
    return tidyLines(raw).join('\n');
  }

  var MONTHS = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
    september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
  };
  var MONTH_RE = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

  function uniq(list) {
    var seen = {};
    return list.filter(function (item) {
      var key = String(item).toLowerCase();
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }

  function findAmounts(text) {
    var out = [];
    var currency = /(?:^|[^\w])((?:US\$|ZAR|USD|EUR|GBP|NGN|KES|R|\$|\u20ac|\u00a3|\u20a6))\s?(\d[\d\s.,']{0,14}\d|\d)/g;
    var m;
    while ((m = currency.exec(text))) {
      var number = m[2].replace(/\s/g, '');
      if (!/\d/.test(number)) continue;
      if (!/[.,]\d{2}\b/.test(number) && number.replace(/\D/g, '').length < 3) continue;
      var sign = m[1].replace('US$', '$');
      var spaced = sign === 'ZAR' || sign === 'USD' || sign === 'EUR' || sign === 'GBP' || sign === 'NGN' || sign === 'KES';
      out.push(sign + (spaced ? ' ' : '') + number);
    }
    var bare = /(?:^|[^\w])(\d{1,3}(?:[ ,]\d{3})+[.,]\d{2}|\d{1,3}[.,]\d{2})(?![\d])/g;
    var bareHits = [];
    while ((m = bare.exec(text))) bareHits.push(m[1]);
    var digits = out.map(function (value) { return value.replace(/\D/g, ''); });
    bareHits.forEach(function (value) {
      var plain = value.replace(/\D/g, '');
      var alreadyThere = digits.some(function (d) { return d === plain || d.slice(-plain.length) === plain; });
      if (!alreadyThere) { out.push(value); digits.push(plain); }
    });
    return uniq(out).slice(0, 8);
  }

  function findDates(text) {
    var out = [];
    var patterns = [
      /\b\d{4}-\d{2}-\d{2}\b/g,
      /\b\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}\b/g,
      new RegExp('\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:' + MONTH_RE + ')\\.?\\s+\\d{2,4}\\b', 'gi'),
      new RegExp('\\b(?:' + MONTH_RE + ')\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b', 'gi')
    ];
    patterns.forEach(function (re) {
      var m;
      while ((m = re.exec(text))) out.push(m[0].replace(/\s+/g, ' ').trim());
    });
    return uniq(out).slice(0, 6);
  }

  function findTimes(text) {
    var out = [];
    var re = /\b\d{1,2}:\d{2}(?::\d{2})?\s?(?:[ap]\.?m\.?)?\b/gi;
    var m;
    while ((m = re.exec(text))) out.push(m[0].replace(/\s+/g, ' ').trim());
    return uniq(out).slice(0, 6);
  }

  function findRefs(text) {
    var out = [];
    var label = /(?:^|[^\w])(?:reference|ref(?:erence)?\s*(?:no|number|#)?|auth(?:orisation|orization)?(?:\s*code)?|transaction\s*(?:id|no|number)?|txn(?:\s*id)?|order\s*(?:no|number|#|id)?|invoice\s*(?:no|number|#)?|tracking\s*(?:no|number|#)?|receipt\s*(?:no|number|#)?|policy\s*(?:no|number|#)?|account\s*(?:no|number)?|statement\s*(?:no|number)?|agreement\s*(?:no|number|#)?|quote\s*(?:no|number|#)?)\s*[:#\-]?\s*([^\n]{0,48})/gi;
    var m;
    while ((m = label.exec(text))) {
      var tokens = String(m[1] || '').split(/\s+/).filter(Boolean).slice(0, 3);
      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i].replace(/^[^A-Za-z0-9]+/, '').replace(/[^A-Za-z0-9\-\/]+$/, '');
        var longEnough = /\d/.test(token) && (/[A-Za-z]/.test(token) ? token.length >= 4 : token.length >= 5);
        if (longEnough) { out.push(token); break; }
      }
    }
    return uniq(out).slice(0, 6);
  }

  function findNames(text) {
    var out = [];
    var re = /(?:^|\n)\s*(?:from|to|payee|merchant|sender|recipient|beneficiary|customer|account\s*(?:name|holder)|name|dear|vendor|store|shop|doctor|provider)\s*[:\-]\s*([A-Za-z][A-Za-z'’.\- ]{1,44})/gi;
    var m;
    while ((m = re.exec(text))) {
      var value = m[1].replace(/\s{2,}/g, ' ').trim();
      if (value.length < 2) continue;
      out.push(value);
    }
    var greeting = /^(?:hi|hello|hey|dear)\s+([A-Z][a-z'’\-]{1,20})\b/;
    var first = tidyLines(text)[0] || '';
    var g = greeting.exec(first);
    if (g) out.push(g[1]);
    return uniq(out).slice(0, 5);
  }

  function findUrls(text) {
    var out = [];
    var re = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
    var m;
    while ((m = re.exec(text))) out.push(m[0].replace(/[.,;:]+$/, ''));
    return uniq(out).slice(0, 4);
  }

  /* ------------------------------------------------------------------ *
   * Sorting a screenshot into a plain type
   * ------------------------------------------------------------------ */

  // Words that are worth points for one type only. Deliberately narrow: a word
  // that turns up everywhere ("hi", "ok", "please") tells us nothing.
  var KEYWORDS = {
    bank: ['transaction', 'debit', 'credit', 'payment', 'paid', 'transfer', 'transferred', 'balance',
      'available balance', 'account', 'account number', 'card ending', 'auth', 'approved', 'declined',
      'beneficiary', 'payee', 'ewallet', 'cash send', 'withdrawal', 'deposit', 'refund', 'bank', 'banking',
      'statement', 'otp', 'once-off', 'instant money', 'capitec', 'fnb', 'first national', 'absa', 'nedbank',
      'standard bank', 'tyme', 'tymebank', 'discovery bank', 'investec', 'bidvest', 'bank zero', 'paypal',
      'stripe', 'yoco', 'snapscan', 'zapper', 'eft', 'successful', 'notification', 'amount', 'charged', 'billed'],
    receipt: ['receipt', 'total', 'subtotal', 'sub total', 'vat', 'change due', 'cashier', 'till', 'qty',
      'basket', 'checkout', 'loyalty', 'points earned', 'thank you for your purchase', 'discount',
      'card payment', 'cash payment', 'pick n pay', 'checkers', 'shoprite', 'woolworths', 'spar', 'makro',
      'takealot', 'uber eats', 'dischem', 'clicks'],
    chat: ['delivered', 'seen', 'typing', 'voice message', 'missed call', 'whatsapp', 'telegram', 'signal',
      'online', 'last seen', 'chat', 'replied', 'message', 'messages', 'group chat'],
    article: ['http', 'https', 'www', 'read more', 'min read', 'share this', 'subscribe', 'newsletter',
      'opinion', 'editor', 'reporter', 'published', 'follow us', 'advertisement', 'related', 'ideas',
      'remember', 'ask', 'call', 'plan', 'note', 'todo', 'to do'],
    document: ['agreement', 'terms', 'conditions', 'clause', 'signature', 'signed', 'policy', 'certificate',
      'contract', 'reference', 'application', 'declaration', 'please note', 'shall', 'hereby', 'whereas',
      'schedule', 'annexure', 'annex', 'id number', 'passport', 'notice', 'statement of', 'confidential',
      'authorised', 'authorized', 'cancellation', 'renewal', 'disputes', 'subscription terms', 'invoice',
      'invoice number', 'payment due', 'terms and conditions', 'within']
  };

  var TYPE_LABELS = {
    bank: 'Bank or payment message',
    receipt: 'Receipt',
    chat: 'Chat',
    article: 'Article or idea',
    document: 'Document',
    other: 'Other'
  };

  // A phrase such as "available balance" says more than a single word, so it
  // scores two points. Repeats of the same word stop counting after the third.
  function countHits(haystack, words) {
    var hits = 0;
    for (var i = 0; i < words.length; i++) {
      var word = words[i];
      var weight = word.indexOf(' ') >= 0 ? 2 : 1;
      var needle = word.indexOf(' ') >= 0 ? word : ' ' + word + ' ';
      var found = 0;
      var from = 0;
      var idx;
      while ((idx = haystack.indexOf(needle, from)) !== -1 && found < 3) {
        found++;
        from = idx + needle.length;
      }
      hits += found * weight;
    }
    return hits;
  }

  function classify(text) {
    var lines = tidyLines(text);
    var joined = ' ' + text.toLowerCase().replace(/[^a-z0-9%.,:;#\-\/ ']/g, ' ').replace(/\s+/g, ' ') + ' ';
    var scores = { bank: 0, receipt: 0, chat: 0, article: 0, document: 0 };
    Object.keys(scores).forEach(function (key) {
      scores[key] += countHits(joined, KEYWORDS[key]);
    });

    var amounts = findAmounts(text);
    var dates = findDates(text);
    var times = findTimes(text);
    var body = lines.join('\n');
    var letters = body.replace(/[^A-Za-z]/g, '').length;
    var avgLen = lines.length ? body.replace(/\s/g, '').length / lines.length : 0;
    var longLines = lines.filter(function (l) { return l.length > 90; }).length;
    var shortLines = lines.filter(function (l) { return l.length > 0 && l.length < 42; }).length;
    var sentenceMarks = (body.match(/[.!?](\s|$)/g) || []).length;

    // Shape of the page says as much as the words on it.
    var numberedClauses = lines.filter(function (l) { return /^\d{1,2}[.)]\s+\S/.test(l); }).length;
    if (amounts.length) { scores.bank += 2; scores.receipt += 1; }
    if (dates.length) { scores.document += 1; scores.bank += 1; }
    if (times.length >= 2 && shortLines >= 3) scores.chat += 3;
    if (shortLines >= 4 && avgLen < 34 && !amounts.length) scores.chat += 1;
    if (longLines >= 3) { scores.article += 3; scores.document += 1; }
    if (sentenceMarks >= 4 && letters > 320) scores.article += 2;
    if (letters > 900 && avgLen > 45) scores.document += 2;
    if (/\bpage\s+\d+\s*(?:of|\/)\s*\d+\b/i.test(body)) scores.document += 4;
    if (numberedClauses >= 2) scores.document += 4;
    if (/\b(?:total|amount due|balance due|to pay)\b[^\n]{0,24}\d/i.test(body)) scores.receipt += 3;
    if (/\b(?:available balance|balance is|acc(?:ount)?\s*(?:no|number|ending))\b/i.test(body)) scores.bank += 4;
    if (/\b(?:delivered|seen|typing|last seen)\b/i.test(body) && shortLines >= 2) scores.chat += 4;
    if (/(?:^|\s)(?:r|zar)\s?\d[\d ,.]*\b/i.test(body) && /\b(?:paid|payment|transaction|debit|credit|card|balance)\b/i.test(body)) scores.bank += 4;
    // A page of short sentences with no numbers reads like a list of ideas.
    if (lines.length >= 4 && avgLen >= 20 && avgLen <= 95 && !amounts.length && !dates.length && times.length === 0 && longLines === 0) scores.article += 3;

    var order = ['document', 'receipt', 'bank', 'chat', 'article'];
    var best = 'other';
    var bestScore = 0;
    order.forEach(function (key) {
      if (scores[key] > bestScore) { bestScore = scores[key]; best = key; }
    });
    if (bestScore < 4) best = 'other';
    var total = 0;
    Object.keys(scores).forEach(function (k) { total += scores[k]; });
    var share = total ? bestScore / total : 0;
    return {
      type: best,
      label: TYPE_LABELS[best],
      score: bestScore,
      scores: scores,
      sure: bestScore >= 8 && share >= 0.4
    };
  }

  /* ------------------------------------------------------------------ *
   * The one or two lines that carry the meaning
   * ------------------------------------------------------------------ */

  var BOILERPLATE = [
    'unsubscribe', 'reply stop', 'opt out', 'terms and conditions apply', 'terms apply',
    'privacy policy', 'all rights reserved', 'tap to', 'swipe', 'click here', 'learn more',
    'powered by', 'download the app', 'follow us', 'share this', 'advertisement', 'sponsored',
    'sign in', 'log in', 'cookie', 'do not reply', 'no reply', 'standard rates', 'ts and cs'
  ];
  var CHROME_LINES = /^(?:\d{1,2}[:.]\d{2}\s*(?:[ap]\.?m\.?)?|\d{1,3}\s*%|lte|5g|4g|3g|wifi|wi-fi|battery|search|back|cancel|done|ok|menu|settings|notifications?)$/i;

  function scoreLine(line, type) {
    var score = 0;
    var lower = line.toLowerCase();
    if (line.length < 3) return -99;
    if (CHROME_LINES.test(line)) return -99;
    if (BOILERPLATE.some(function (b) { return lower.indexOf(b) !== -1; })) score -= 6;
    if (/^by\s+[A-Z]/.test(line)) score -= 8;
    if (/^[a-z]/.test(line)) score -= 4;
    if (/^[A-Z]/.test(line) && line.split(' ').length >= 8) score += 1;
    if (/\d+\s*min\s*read/i.test(line)) score -= 8;
    if (/^(?:share|subscribe|follow|advertisement|related|comments)\b/i.test(line)) score -= 4;
    if (findAmounts(line).length) score += 5;
    if (findDates(line).length) score += 3;
    if (findRefs(line).length) score += 2;
    if (/\b(?:paid|payment|approved|declined|received|sent|booked|confirmed|due|total|balance|refund|charged|order)\b/i.test(line)) score += 3;
    if (line.length >= 25 && line.length <= 200) score += 3;
    else if (line.length < 12) score -= 3;
    if (line.length >= 60 && /[.!?]$/.test(line)) score += 2;
    if (/^[\d\s.,:%R$€£\-+]+$/.test(line)) score -= 2;
    if (/^(?:https?:\/\/|www\.)/i.test(line)) score -= 1;
    if (KEYWORDS[type] && countHits(' ' + lower + ' ', KEYWORDS[type])) score += 2;
    if (type === 'chat' && /^(?:you|\d{1,2}:\d{2})\b/i.test(line)) score += 1;
    return score;
  }

  function summarise(text, type) {
    var lines = tidyLines(text);
    if (!lines.length) return '';
    var ranked = lines.map(function (line, index) {
      return { line: line, index: index, score: scoreLine(line, type) };
    }).filter(function (row) { return row.score > -50; });
    ranked.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.index - b.index;
    });
    var best = ranked.length ? ranked[0] : null;
    if (!best || best.score < 3) best = { line: lines[0], index: 0, score: 0 };
    var picked = [best];
    // A second line only when it sits right under the first, so two different
    // chat messages never get glued into one sentence.
    if (type !== 'chat') {
      for (var i = 0; i < ranked.length; i++) {
        var row = ranked[i];
        if (row === best) continue;
        var continues = /^[a-z(]/.test(row.line);
        if (row.index === best.index + 1 && (row.score >= 4 || continues)) { picked.push(row); break; }
      }
    }
    picked.sort(function (a, b) { return a.index - b.index; });
    var sentence = picked.map(function (p) { return p.line; }).join(' ').replace(/\s+/g, ' ').trim();
    if (sentence.length > 260) sentence = sentence.slice(0, 257).replace(/[\s,;:.]+$/, '') + '…';
    return sentence;
  }

  function keyLines(text) {
    var lines = tidyLines(text);
    var scored = lines.map(function (line, index) {
      var score = 0;
      if (findAmounts(line).length) score += 3;
      if (findDates(line).length) score += 2;
      if (findRefs(line).length) score += 2;
      if (/\b(?:total|balance|paid|due|approved|declined|order|invoice|reference|ref|account)\b/i.test(line)) score += 2;
      if (line.length > 4 && line.length < 120) score += 1;
      return { line: line, score: score, index: index };
    }).filter(function (row) { return row.score >= 3; });
    scored.sort(function (a, b) { return b.score - a.score || a.index - b.index; });
    return scored.slice(0, 6).map(function (row) { return row.line; });
  }

  function analyse(text, fileName) {
    var clean = collapse(text);
    var kind = classify(clean);
    var fields = {
      amounts: findAmounts(clean),
      dates: findDates(clean),
      times: findTimes(clean),
      refs: findRefs(clean),
      names: findNames(clean),
      urls: findUrls(clean)
    };
    return {
      file: fileName,
      type: kind.type,
      label: kind.label,
      sure: kind.sure,
      summary: summarise(clean, kind.type),
      fields: fields,
      keys: keyLines(clean),
      text: clean,
      chars: clean.replace(/\s/g, '').length
    };
  }

  /* ------------------------------------------------------------------ *
   * The running text file
   * ------------------------------------------------------------------ */

  var MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function stamp(date) {
    var h = date.getHours();
    var suffix = h < 12 ? 'am' : 'pm';
    var hour = h % 12;
    if (hour === 0) hour = 12;
    var minute = String(date.getMinutes()).length === 1 ? '0' + date.getMinutes() : date.getMinutes();
    return DAY_NAMES[date.getDay()] + ' ' + date.getDate() + ' ' + MONTH_NAMES[date.getMonth()] + ' ' +
      date.getFullYear() + ', ' + hour + ':' + minute + ' ' + suffix;
  }

  function sizeText(bytes) {
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function notesHeader() {
    return 'SCREENSHOT NOTES\n' +
      'Read from the screenshots in this folder on this computer. New entries are added at the bottom.\n' +
      'The pictures themselves can be deleted once their text is here.\n' +
      'Written by Screenshot Cleaner v' + VERSION + ', running inside the browser. Nothing was uploaded.\n';
  }

  function entryFor(result, file, when) {
    var out = [];
    out.push('');
    out.push('--------------------------------------------------------------------------------');
    out.push(stamp(when) + '   -   ' + result.label);
    out.push('File: ' + file.name + '   (' + sizeText(file.size) + ')');
    if (result.fields.amounts.length) out.push('Amount: ' + result.fields.amounts.join('   |   '));
    if (result.fields.dates.length) out.push('Date: ' + result.fields.dates.join('   |   '));
    if (result.fields.times.length) out.push('Time: ' + result.fields.times.join('   |   '));
    if (result.fields.refs.length) out.push('Reference: ' + result.fields.refs.join('   |   '));
    if (result.fields.names.length) out.push('Name: ' + result.fields.names.join('   |   '));
    if (result.fields.urls.length) out.push('Link: ' + result.fields.urls.join('   |   '));
    if (result.summary) out.push('Summary: ' + result.summary);
    out.push('Text:');
    var lines = result.text.split('\n');
    for (var i = 0; i < lines.length; i++) out.push('    ' + lines[i]);
    out.push('');
    return out.join('\n');
  }

  // A screenshot counts as saved when the notes name it together with its size.
  function keyOf(name, size) { return name + '|' + size; }

  function savedKeysFrom(text) {
    var keys = {};
    var re = /^File: (.+?) {3}\(([\d.]+ (?:KB|MB))\)$/gm;
    var m;
    while ((m = re.exec(text))) keys[m[1] + '|' + m[2]] = true;
    return keys;
  }

  async function readNotes(dir) {
    try {
      var handle = await dir.getFileHandle(NOTES_NAME);
      var file = await handle.getFile();
      var text = await file.text();
      return { exists: true, text: text, keys: savedKeysFrom(text) };
    } catch (err) {
      if (err && (err.name === 'NotFoundError' || err.name === 'TypeMismatchError')) {
        return { exists: false, text: '', keys: {} };
      }
      throw err;
    }
  }

  async function writeNotes(dir, text) {
    var handle = await dir.getFileHandle(NOTES_NAME, { create: true });
    var writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
  }

  /* ------------------------------------------------------------------ *
   * Reading one picture
   * ------------------------------------------------------------------ */

  var workerPromise = null;
  var workerLogger = null;
  var engineScript = null;

  // The reading engine is fetched once and then kept on this computer by the
  // saved copy in sw.js, so later runs work without a good connection.
  function loadEngine() {
    if (window.Tesseract) return Promise.resolve();
    if (engineScript) return engineScript;
    engineScript = new Promise(function (resolve, reject) {
      var tag = document.createElement('script');
      tag.src = ENGINE.script;
      tag.onload = function () { resolve(); };
      tag.onerror = function () {
        engineScript = null;
        reject(new Error('The reading engine could not be downloaded. Check the connection once and try again.'));
      };
      document.head.appendChild(tag);
    });
    return engineScript;
  }

  function hasSimd() {
    try {
      return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123,
        3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch (err) {
      return false;
    }
  }

  function startWorker() {
    if (workerPromise) return workerPromise;
    workerPromise = (async function () {
      await loadEngine();
      if (!window.Tesseract) throw new Error('The reading engine did not load. Check the connection once, then reload the page.');
      var worker = await window.Tesseract.createWorker('eng', 1, {
        workerPath: ENGINE.worker,
        corePath: hasSimd() ? ENGINE.coreSimd : ENGINE.corePlain,
        langPath: ENGINE.lang,
        gzip: true,
        logger: function (m) { if (workerLogger) workerLogger(m); },
        errorHandler: function (e) { console.warn('[ocr]', e); }
      });
      await worker.setParameters({
        tessedit_pageseg_mode: '3',
        preserve_interword_spaces: '1',
        user_defined_dpi: '300'
      });
      return worker;
    })();
    workerPromise.catch(function () { workerPromise = null; });
    return workerPromise;
  }

  async function stopWorker() {
    var worker = null;
    try { worker = await workerPromise; } catch (e) { worker = null; }
    workerPromise = null;
    if (worker) { try { await worker.terminate(); } catch (e) { /* already gone */ } }
  }

  // Screenshots are often dark. Invert those so the text is dark on light,
  // which is what the reader expects, and scale small ones up.
  async function prepareCanvas(file) {
    var bitmap = await createImageBitmap(file);
    var width = bitmap.width;
    var height = bitmap.height;
    var scale = 1;
    if (width < 1500) scale = Math.min(2.5, 1500 / width);
    else if (width > 2200) scale = 2200 / width;
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (bitmap.close) bitmap.close();

    var image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    var data = image.data;
    var sum = 0;
    var samples = 0;
    for (var i = 0; i < data.length; i += 4 * 53) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      samples++;
    }
    var mean = samples ? sum / samples : 255;
    if (mean < 118) {
      for (var j = 0; j < data.length; j += 4) {
        data[j] = 255 - data[j];
        data[j + 1] = 255 - data[j + 1];
        data[j + 2] = 255 - data[j + 2];
      }
      ctx.putImageData(image, 0, 0);
    }
    return canvas;
  }

  async function readPicture(file, onProgress) {
    var canvas = await prepareCanvas(file);
    var worker = await startWorker();
    workerLogger = onProgress || null;
    var response;
    try {
      response = await worker.recognize(canvas);
    } finally {
      workerLogger = null;
      canvas.width = 0;
      canvas.height = 0;
    }
    var text = collapse(response && response.data ? response.data.text : '');
    return { text: text, letters: text.replace(/[^A-Za-z0-9]/g, '').length };
  }

  /* ------------------------------------------------------------------ *
   * The run
   * ------------------------------------------------------------------ */

  function pause(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms || 0); });
  }

  async function listImages(dir) {
    var images = [];
    var others = 0;
    for await (var entry of dir.values()) {
      if (!entry || entry.kind !== 'file') continue;
      if (entry.name === NOTES_NAME) continue;
      if (IMAGE_RE.test(entry.name)) images.push(entry);
      else others++;
    }
    images.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); });
    return { images: images, others: others };
  }

  /**
   * @param dir     a FileSystemDirectoryHandle
   * @param options {dryRun, onEvent, shouldStop}
   */
  async function runPipeline(dir, options) {
    var opts = options || {};
    var emit = opts.onEvent || function () {};
    var dryRun = !!opts.dryRun;
    var stopped = false;

    function checkStop() {
      if (opts.shouldStop && opts.shouldStop()) stopped = true;
      return stopped;
    }

    emit({ type: 'scan' });
    var listing = await listImages(dir);
    var images = listing.images;
    var notes = await readNotes(dir);
    var notesText = notes.exists ? notes.text : notesHeader();
    var saved = notes.keys;

    emit({ type: 'found', total: images.length, others: listing.others, notesExist: notes.exists });

    var done = [];
    var failed = [];
    var alreadySaved = [];
    var deletable = [];
    var written = 0;

    for (var i = 0; i < images.length; i++) {
      if (checkStop()) break;
      var handle = images[i];
      var name = handle.name;
      var file;
      try {
        file = await handle.getFile();
      } catch (err) {
        failed.push({ name: name, reason: 'the file could not be opened' });
        emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'failed', reason: 'could not open the file' });
        continue;
      }
      var key = keyOf(name, sizeText(file.size));

      emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'reading' });

      if (saved[key]) {
        alreadySaved.push(name);
        deletable.push(name);
        emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'skipped', reason: 'already in the notes from an earlier run' });
        await pause(10);
        continue;
      }

      var result = null;
      try {
        var read = await readPicture(file, function (progress) {
          if (progress && progress.status === 'recognizing text') {
            emit({ type: 'ocr', name: name, progress: progress.progress || 0 });
          }
        });
        if (read.letters < MIN_TEXT_CHARS) {
          failed.push({ name: name, reason: 'no readable text was found in it' });
          emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'failed', reason: 'no readable text found, so it was left alone' });
          await pause(10);
          continue;
        }
        result = analyse(read.text, name);
        result.size = file.size;
      } catch (err) {
        failed.push({ name: name, reason: 'it could not be read as a picture' });
        emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'failed', reason: 'could not be read as a picture, so it was left alone' });
        await pause(10);
        continue;
      }

      var entry = entryFor(result, file, new Date());

      if (dryRun) {
        done.push(result);
        emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'would-save', result: result });
        await pause(10);
        continue;
      }

      // Write, then read the file back and confirm the entry is really there
      // before this picture is ever allowed into the delete list.
      try {
        var nextText = notesText.replace(/\s+$/, '') + '\n' + entry + '\n';
        await writeNotes(dir, nextText);
        var after = await readNotes(dir);
        if (!after.keys[key]) throw new Error('the entry did not appear in the file');
        notesText = after.text;
        saved = after.keys;
        written++;
        done.push(result);
        deletable.push(name);
        emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'saved', result: result });
      } catch (err) {
        failed.push({ name: name, reason: 'the text could not be written to the notes file' });
        emit({ type: 'item', name: name, index: i + 1, total: images.length, status: 'failed', reason: 'the text could not be written, so the picture was left alone' });
      }
      await pause(10);
    }

    emit({
      type: 'done',
      dryRun: dryRun,
      stopped: stopped,
      total: images.length,
      saved: done.length,
      written: written,
      alreadySaved: alreadySaved.length,
      failed: failed,
      deletable: dryRun ? [] : deletable,
      results: done,
      notesExist: notes.exists || written > 0
    });

    return { done: done, failed: failed, deletable: dryRun ? [] : deletable, stopped: stopped, notes: notesText };
  }

  async function deletePictures(dir, names, onProgress) {
    var deleted = [];
    var failures = [];
    for (var i = 0; i < names.length; i++) {
      try {
        await dir.removeEntry(names[i]);
        deleted.push(names[i]);
        if (onProgress) onProgress({ name: names[i], deleted: deleted.length, total: names.length, ok: true });
      } catch (err) {
        failures.push({ name: names[i], error: err && err.message ? err.message : String(err) });
        if (onProgress) onProgress({ name: names[i], deleted: deleted.length, total: names.length, ok: false });
      }
      await pause(30);
    }
    return { deleted: deleted, failures: failures };
  }

  /* ------------------------------------------------------------------ *
   * The phone path
   *
   * A phone has no folder picker, so the screenshots come in through the
   * Gallery's own file picker. The reading, the sorting and the notes file are
   * the same code the folder path uses. A web page cannot delete pictures on
   * Android, so this path never pretends to: it says where the file went and
   * how to clear the photos by hand.
   * ------------------------------------------------------------------ */

  var PHONE_DB = 'screenshot-cleaner-phone';
  var PHONE_STORE = 'runs';
  var PHONE_RECORD = 'current';
  var PHONE_BATCH = 3;

  function notesHeaderPhone() {
    return 'SCREENSHOT NOTES\n' +
      'Read from the screenshots chosen on this phone. New entries are added at the bottom.\n' +
      'The pictures themselves can be deleted once their text is here.\n' +
      'Written by Screenshot Cleaner v' + VERSION + ', running inside the browser. Nothing was uploaded.\n';
  }

  // The same order the folder path uses, so a batch lands the same way.
  function sortPictures(a, b) {
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  }

  function phoneKeyOf(file) { return keyOf(file.name, sizeText(file.size)); }

  var phoneMemory = { record: null };

  function phoneDbOpen() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('no store on this browser')); return; }
      var request;
      try { request = window.indexedDB.open(PHONE_DB, 1); }
      catch (err) { reject(err); return; }
      request.onupgradeneeded = function () {
        if (!request.result.objectStoreNames.contains(PHONE_STORE)) {
          request.result.createObjectStore(PHONE_STORE);
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('the store did not open')); };
    });
  }

  // What has already been read is kept on the phone as the run goes, so a
  // stopped run or a closed tab does not throw the work away.
  async function phoneLoad() {
    try {
      var db = await phoneDbOpen();
      return await new Promise(function (resolve) {
        var request = db.transaction(PHONE_STORE, 'readonly').objectStore(PHONE_STORE).get(PHONE_RECORD);
        request.onsuccess = function () { resolve(request.result || phoneMemory.record); };
        request.onerror = function () { resolve(phoneMemory.record); };
      });
    } catch (err) {
      return phoneMemory.record;
    }
  }

  async function phoneKeep(record) {
    phoneMemory.record = record;
    try {
      var db = await phoneDbOpen();
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(PHONE_STORE, 'readwrite');
        tx.objectStore(PHONE_STORE).put(record, PHONE_RECORD);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
      return true;
    } catch (err) {
      return false;
    }
  }

  async function phoneForget() {
    phoneMemory.record = null;
    try {
      var db = await phoneDbOpen();
      await new Promise(function (resolve) {
        var tx = db.transaction(PHONE_STORE, 'readwrite');
        tx.objectStore(PHONE_STORE).delete(PHONE_RECORD);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      });
    } catch (err) { /* nothing else holds a copy */ }
  }

  /**
   * Read the chosen pictures and add them to the notes kept on this phone.
   * @param files   File[] straight from the Gallery picker
   * @param options {onEvent, shouldStop}
   */
  async function readPhoneFiles(files, options) {
    var opts = options || {};
    var emit = opts.onEvent || function () {};
    var stopped = false;

    function checkStop() {
      if (opts.shouldStop && opts.shouldStop()) stopped = true;
      return stopped;
    }

    var pictures = Array.prototype.slice.call(files || []).sort(sortPictures);
    emit({ type: 'found', total: pictures.length });

    var kept = await phoneLoad();
    var notesText = kept && kept.notes ? kept.notes : notesHeaderPhone();
    var saved = kept && kept.keys ? kept.keys : {};
    var before = kept && kept.count ? kept.count : 0;
    if (before) emit({ type: 'resume', count: before });

    var written = 0;
    var skipped = [];
    var failed = [];
    var results = [];

    for (var i = 0; i < pictures.length; i++) {
      if (checkStop()) break;
      var file = pictures[i];
      var key = phoneKeyOf(file);

      emit({ type: 'item', name: file.name, index: i + 1, total: pictures.length, status: 'reading' });

      if (saved[key]) {
        skipped.push(file.name);
        emit({ type: 'item', name: file.name, index: i + 1, total: pictures.length, status: 'skipped', reason: 'already in the notes from an earlier run' });
        await pause(10);
        continue;
      }

      var result = null;
      try {
        var read = await readPicture(file, function (progress) {
          if (progress && progress.status === 'recognizing text') {
            emit({ type: 'ocr', name: file.name, progress: progress.progress || 0 });
          }
        });
        if (read.letters < MIN_TEXT_CHARS) {
          failed.push({ name: file.name, reason: 'no readable text was found in it' });
          emit({ type: 'item', name: file.name, index: i + 1, total: pictures.length, status: 'failed', reason: 'no readable text found, so it was left alone' });
          await pause(10);
          continue;
        }
        result = analyse(read.text, file.name);
        result.size = file.size;
      } catch (err) {
        failed.push({ name: file.name, reason: 'it could not be read as a picture' });
        emit({ type: 'item', name: file.name, index: i + 1, total: pictures.length, status: 'failed', reason: 'could not be read as a picture, so it was left alone' });
        await pause(10);
        continue;
      }

      notesText = notesText.replace(/\s+$/, '') + '\n' + entryFor(result, file, new Date()) + '\n';
      var check = savedKeysFrom(notesText);
      if (!check[key]) {
        failed.push({ name: file.name, reason: 'the entry did not land in the notes' });
        emit({ type: 'item', name: file.name, index: i + 1, total: pictures.length, status: 'failed', reason: 'the entry did not land in the notes, so it was left alone' });
        continue;
      }
      saved = check;
      written++;
      results.push(result);

      var keptOnPhone = await phoneKeep({
        id: PHONE_RECORD,
        notes: notesText,
        keys: saved,
        count: before + written,
        updated: new Date().toISOString()
      });

      emit({
        type: 'item', name: file.name, index: i + 1, total: pictures.length,
        status: 'saved', result: result, keptOnPhone: keptOnPhone
      });

      // Batched work: the page gets a moment between pictures, and a longer
      // one at the end of each batch, so a long run never freezes the screen.
      await pause((i + 1) % PHONE_BATCH === 0 ? 90 : 15);
    }

    var outcome = {
      type: 'done',
      notes: notesText,
      total: pictures.length,
      written: written,
      skipped: skipped.length,
      failed: failed,
      stopped: stopped,
      count: before + written,
      results: results
    };
    emit(outcome);
    return outcome;
  }

  // The notes file goes through the browser's own download, which on Android
  // lands in the Downloads folder. This has to run from a tap, so the download
  // is the person's own action and not something the page does behind them.
  var phoneUrl = '';

  function saveNotesFile(text) {
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = NOTES_NAME;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    var previous = phoneUrl;
    phoneUrl = url;
    if (previous) {
      setTimeout(function () { try { URL.revokeObjectURL(previous); } catch (err) { /* already gone */ } }, 60000);
    }
    return url;
  }
  /* ------------------------------------------------------------------ *
   * The page
   * ------------------------------------------------------------------ */

  var $ = function (id) { return document.getElementById(id); };

  var S = {
    mode: 'phone',
    files: [],
    urls: [],
    thumbs: {},
    busy: false,
    stop: false,
    notes: '',
    count: 0,
    savedUrl: '',
    dir: null,
    deletable: []
  };

  var SHORT = {
    bank: 'Bank',
    receipt: 'Receipt',
    chat: 'Chat',
    article: 'Idea',
    document: 'Document',
    other: 'Other'
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  var toastTimer = null;
  function toast(message) {
    var box = $('toast');
    if (!box) return;
    box.textContent = message;
    box.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.classList.remove('on'); }, 4200);
  }

  function show(card, yes) {
    if (!card) return;
    card.classList.toggle('hide', !yes);
    if (yes) {
      card.classList.remove('enter');
      // restart the entrance so it reads as a new state, not a jump
      void card.offsetWidth;
      card.classList.add('enter');
    }
  }

  function setHero(count, note) {
    $('heroNum').textContent = String(count);
    $('heroLab').innerHTML = note || ('screenshot' + (count === 1 ? '' : 's') + ' in the notes');
  }

  /* ---------- theme ---------- */

  function setTheme(name) {
    document.documentElement.setAttribute('data-theme', name);
    try { localStorage.setItem('sc-theme', name); } catch (err) { /* private mode */ }
  }

  function initTheme() {
    var saved = '';
    try { saved = String(localStorage.getItem('sc-theme') || ''); } catch (err) { saved = ''; }
    setTheme(saved === 'dark' ? 'dark' : 'light');
    $('theme').addEventListener('click', function () {
      var now = document.documentElement.getAttribute('data-theme');
      setTheme(now === 'dark' ? 'light' : 'dark');
    });
  }

  /* ---------- which page ---------- */

  function pickMode() {
    var forced = '';
    try { forced = String(new URLSearchParams(location.search).get('mode') || ''); } catch (err) { forced = ''; }
    if (forced === 'phone' || forced === 'desktop') return forced;
    var ua = navigator.userAgent || '';
    if (/Android|iPhone|iPod|iPad/i.test(ua)) return 'phone';
    if (/Mobile/i.test(ua)) return 'phone';
    if (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua)) return 'phone';
    return 'desktop';
  }

  function applyMode() {
    S.mode = pickMode();
    document.documentElement.setAttribute('data-mode', S.mode);
    $('phoneView').classList.toggle('hide', S.mode !== 'phone');
    $('deskView').classList.toggle('hide', S.mode !== 'desktop');
  }

  /* ---------- choosing pictures ---------- */

  var PICTURE_RE = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i;

  function isPicture(file) {
    if (!file) return false;
    if (/^image\//i.test(file.type || '')) return true;
    return PICTURE_RE.test(file.name || '');
  }

  function dropThumbs() {
    S.urls.forEach(function (url) {
      try { URL.revokeObjectURL(url); } catch (err) { /* already gone */ }
    });
    S.urls = [];
    S.thumbs = {};
  }

  function thumbFor(file) {
    if (!file) return '';
    if (!S.thumbs[file.name]) {
      var url = URL.createObjectURL(file);
      S.urls.push(url);
      S.thumbs[file.name] = url;
    }
    return S.thumbs[file.name];
  }

  function renderThumbs() {
    var box = $('thumbs');
    box.innerHTML = '';
    var shown = Math.min(S.files.length, 8);
    for (var i = 0; i < shown; i++) {
      var cell = el('div', 'thumb');
      var img = el('img');
      img.src = thumbFor(S.files[i]);
      img.alt = '';
      cell.appendChild(img);
      box.appendChild(cell);
    }
    if (S.files.length > shown) {
      box.appendChild(el('div', 'thumb more', '+' + (S.files.length - shown)));
    }
  }

  function addFiles(list) {
    var all = Array.prototype.slice.call(list || []).filter(Boolean);
    if (!all.length) return;

    var pictures = all.filter(isPicture);
    var notPictures = all.length - pictures.length;
    var seen = {};
    S.files.forEach(function (file) { seen[file.name + '|' + file.size] = true; });

    var added = 0;
    pictures.forEach(function (file) {
      var key = file.name + '|' + file.size;
      if (seen[key]) return;
      seen[key] = true;
      S.files.push(file);
      added++;
    });

    if (!added) {
      toast(notPictures
        ? 'Nothing there was a picture. Open the Screenshots folder itself.'
        : 'Those are already in the list.');
      return;
    }

    $('chosenTitle').textContent = S.files.length + (S.files.length === 1 ? ' screenshot' : ' screenshots');
    renderThumbs();
    show($('getCard'), false);
    show($('chosenCard'), true);
    if (notPictures) toast(notPictures + ' file' + (notPictures === 1 ? ' was' : 's were') + ' not a picture, so it was left out.');
    $('chosenCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function clearChosen() {
    S.files = [];
    dropThumbs();
    $('thumbs').innerHTML = '';
    show($('chosenCard'), false);
    show($('getCard'), true);
  }

  /* ---------- one row in the results ---------- */

  function factRow(result) {
    var box = el('div', 'row-facts');
    var fields = result.fields || {};
    var facts = [];
    if (fields.amounts && fields.amounts.length) facts.push(fields.amounts[0]);
    if (fields.dates && fields.dates.length) facts.push(fields.dates[0]);
    if (fields.refs && fields.refs.length) facts.push(fields.refs[0]);
    facts.slice(0, 3).forEach(function (fact) {
      box.appendChild(el('span', 'fact', fact));
    });
    return facts.length ? box : null;
  }

  function addRow(target, result, file, kind) {
    var row = el('li', 'row');
    var cell = el('div', 'row-thumb');
    var url = file ? thumbFor(file) : '';
    if (url) {
      var img = el('img');
      img.src = url;
      img.alt = '';
      cell.appendChild(img);
    }
    row.appendChild(cell);

    var body = el('div', 'row-body');
    var top = el('div', 'row-top');
    var label = kind === 'failed' ? 'Left alone' : (SHORT[result.type] || 'Other');
    var chip = el('span', 'chip' + (kind === 'failed' ? ' grey' : ''), label);
    top.appendChild(chip);
    var name = file ? file.name : (result.file || '');
    if (name) {
      var nameEl = el('span', 'row-name', name);
      nameEl.title = name;
      top.appendChild(nameEl);
    }
    body.appendChild(top);

    var summary = kind === 'failed'
      ? (result.reason || 'No readable text was found in it.')
      : (result.summary || result.keys && result.keys[0] || 'No summary.');
    body.appendChild(el('p', 'row-sum', summary));

    if (kind !== 'failed') {
      var facts = factRow(result);
      if (facts) body.appendChild(facts);
    }

    row.appendChild(body);
    target.appendChild(row);
  }

  /* ---------- the phone run ---------- */

  function setRunProgress(done, total) {
    var pct = total ? Math.round((done / total) * 100) : 0;
    $('runBar').style.width = pct + '%';
    $('runPct').textContent = pct + '%';
    $('runCount').textContent = done + ' of ' + total;
  }

  async function startPhoneRun() {
    if (S.busy || !S.files.length) return;
    S.busy = true;
    S.stop = false;

    var total = S.files.length;
    var done = 0;
    var started = Date.now();

    show($('chosenCard'), false);
    show($('doneCard'), false);
    show($('runCard'), true);
    $('rows').innerHTML = '';
    show($('resultsWrap'), true);
    setRunProgress(0, total);
    $('runFile').textContent = 'Getting the reader ready…';

    try {
      var outcome = await readPhoneFiles(S.files, {
        shouldStop: function () { return S.stop; },
        onEvent: function (event) {
          if (event.type === 'found') {
            $('runFile').textContent = 'Reading ' + event.total + ' screenshot' + (event.total === 1 ? '' : 's') + '…';
          } else if (event.type === 'resume') {
            toast(event.count + ' from an earlier run are already in the notes.');
          } else if (event.type === 'ocr') {
            $('runFile').textContent = event.name + ' · ' + Math.round((event.progress || 0) * 100) + '%';
          } else if (event.type === 'item') {
            if (event.status === 'reading') {
              $('runFile').textContent = 'Reading ' + event.name;
            } else {
              done++;
              setRunProgress(done, total);
              $('runFile').textContent = event.name;
              var file = null;
              for (var i = 0; i < S.files.length; i++) {
                if (S.files[i].name === event.name) { file = S.files[i]; break; }
              }
              if (event.status === 'saved' && event.result) {
                addRow($('rows'), event.result, file, 'saved');
              } else if (event.status === 'failed') {
                addRow($('rows'), { type: 'other', reason: event.reason }, file, 'failed');
              }
              if (event.keptOnPhone === false) {
                $('runFile').textContent = event.name + ' (keep this page open)';
              }
              var seconds = Math.round((Date.now() - started) / 1000);
              var left = Math.max(0, total - done);
              if (left) {
                var each = seconds / Math.max(1, done);
                var eta = Math.round(each * left);
                $('runCount').textContent = done + ' of ' + total + ' · ' + (eta < 60 ? eta + 's' : Math.round(eta / 60) + 'm left');
              }
            }
          }
        }
      });

      S.notes = outcome.notes;
      S.count = outcome.count;
      finishPhoneRun(outcome);
    } catch (err) {
      show($('runCard'), false);
      show($('doneCard'), true);
      $('doneLine').textContent = 'The reader stopped';
      toast(err && err.message ? err.message : 'Something went wrong reading those pictures.');
      show($('chosenCard'), true);
    } finally {
      S.busy = false;
      stopWorker();
    }
  }

  function finishPhoneRun(outcome) {
    setRunProgress(outcome.total, outcome.total);
    show($('runCard'), false);

    var wrote = outcome.written || 0;
    var skipped = outcome.skipped || 0;
    var failed = outcome.failed || [];

    if (wrote) {
      $('doneLine').textContent = wrote + (wrote === 1 ? ' screenshot read' : ' screenshots read');
    } else if (skipped) {
      $('doneLine').textContent = 'Nothing new to read';
    } else {
      $('doneLine').textContent = 'No text found';
    }
    show($('doneCard'), true);

    setHero(outcome.count || 0);
    $('save').disabled = !String(S.notes || '').trim();

    if (skipped) toast(skipped + ' were already in the notes from an earlier run.');
    if (failed.length) toast(failed.length + ' had no readable text, so ' + (failed.length === 1 ? 'it was' : 'they were') + ' left alone.');

    if (outcome.count) {
      show($('resultsWrap'), true);
      $('resultsTitle').textContent = 'What it read';
    }
    if (wrote) $('doneCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------- saving ---------- */

  function doSave() {
    var text = String(S.notes || '');
    if (!text.trim() || S.busy) return;

    var url = saveNotesFile(text);
    S.savedUrl = url;
    var entries = (text.match(/^File: /gm) || []).length || S.count;

    var box = $('savedBox');
    box.innerHTML = '';
    box.classList.remove('hide');

    var panel = el('div', 'saved-box');
    panel.innerHTML = '<svg class="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.4l2.7 2.6L16 9.6"/></svg>';
    var words = el('div');
    var title = el('b', null, 'Saved to Downloads');
    var line = el('span', null, entries + ' entr' + (entries === 1 ? 'y' : 'ies') + ' in ' + NOTES_NAME + '. Open it from the download arrow at the top of your screen, or from Files › Downloads.');
    words.appendChild(title);
    words.appendChild(line);
    panel.appendChild(words);
    box.appendChild(panel);

    var actions = el('div', 'saved-actions');
    var open = el('a', 'link', 'Open it now');
    open.href = url;
    open.target = '_blank';
    open.rel = 'noopener';
    open.style.textDecoration = 'none';
    actions.appendChild(open);
    var fresh = el('button', 'link', 'Start a new file');
    fresh.type = 'button';
    fresh.addEventListener('click', doForget);
    actions.appendChild(fresh);
    box.appendChild(actions);

    $('save').disabled = true;
    $('deleteCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function doForget() {
    if (S.busy) return;
    var ok = window.confirm('Start a new notes file? What was read on this phone is forgotten, so the next one begins empty. A notes file you already saved stays in Downloads.');
    if (!ok) return;
    await phoneForget();
    S.notes = '';
    S.count = 0;
    S.savedUrl = '';
    S.files = [];
    dropThumbs();
    $('thumbs').innerHTML = '';
    $('rows').innerHTML = '';
    $('savedBox').classList.add('hide');
    $('savedBox').innerHTML = '';
    $('save').disabled = true;
    show($('resultsWrap'), false);
    show($('doneCard'), false);
    show($('chosenCard'), false);
    show($('getCard'), true);
    setHero(0);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function initPhone() {
    setHero(0);
    $('save').disabled = true;
    var kept = await phoneLoad();
    if (kept && kept.notes && kept.count) {
      S.notes = kept.notes;
      S.count = kept.count;
      setHero(kept.count, kept.count + ' in the notes · <b>not saved yet</b>');
      show($('doneCard'), true);
      $('doneLine').textContent = kept.count + (kept.count === 1 ? ' screenshot kept' : ' screenshots kept');
      $('save').disabled = false;
    }
  }

  /* ---------- the desktop run ---------- */

  function deskProgress(done, total) {
    var pct = total ? Math.round((done / total) * 100) : 0;
    $('dBar').style.width = pct + '%';
    $('dPct').textContent = pct + '%';
    $('dCount').textContent = done + ' of ' + total;
  }

  async function pickFolder() {
    if (!window.showDirectoryPicker) {
      toast('This browser cannot open a folder. Use Chrome or Edge on a computer.');
      return;
    }
    try {
      S.dir = await window.showDirectoryPicker({ id: 'screenshot-cleaner', mode: 'readwrite', startIn: 'pictures' });
    } catch (err) {
      return;
    }
    $('folder').textContent = S.dir.name;
    $('folder').style.color = 'var(--ink)';
    show($('dRunCard'), true);
    $('dStatus').textContent = 'Press save to read every picture in this folder, or preview first.';
    $('dCount').textContent = 'Ready';
  }

  async function startDeskRun(dryRun) {
    if (!S.dir || S.busy) return;
    S.busy = true;
    S.stop = false;
    $('run').disabled = true;
    $('preview').disabled = true;
    $('pick').disabled = true;
    show($('dStop'), true);
    show($('dDoneCard'), false);
    $('dRows').innerHTML = '';
    show($('dResultsWrap'), true);
    deskProgress(0, 0);
    $('dStatus').textContent = 'Looking in the folder…';

    var total = 0;
    var done = 0;

    try {
      var outcome = await runPipeline(S.dir, {
        dryRun: dryRun,
        shouldStop: function () { return S.stop; },
        onEvent: function (event) {
          if (event.type === 'found') {
            total = event.total;
            deskProgress(0, total);
            $('dStatus').textContent = total
              ? total + ' picture' + (total === 1 ? '' : 's') + ' in the folder.'
              : 'There are no pictures in this folder.';
          } else if (event.type === 'ocr') {
            $('dStatus').textContent = event.name + ' · ' + Math.round((event.progress || 0) * 100) + '%';
          } else if (event.type === 'item') {
            if (event.status === 'reading') {
              $('dStatus').textContent = 'Reading ' + event.name;
            } else {
              done++;
              deskProgress(done, total);
              $('dStatus').textContent = event.name;
              if (event.result) addRow($('dRows'), event.result, null, 'saved');
              else if (event.status === 'failed') addRow($('dRows'), { type: 'other', reason: event.reason, file: event.name }, null, 'failed');
            }
          }
        }
      });

      S.deletable = outcome.deletable || [];
      $('run').disabled = false;
      $('preview').disabled = false;
      $('pick').disabled = false;

      if (dryRun) {
        $('dStatus').textContent = 'Preview finished. Nothing was written and nothing was deleted.';
        $('dDoneCard').classList.add('hide');
      } else {
        var wrote = outcome.done.length;
        $('dStatus').textContent = wrote
          ? 'Saved ' + wrote + ' entr' + (wrote === 1 ? 'y' : 'ies') + ' into ' + NOTES_NAME + '.'
          : 'Nothing new was written.';
        $('dDoneLead').textContent = wrote
          ? 'Every entry was read back from ' + NOTES_NAME + ' and checked, so the text is really there. The pictures can go now.'
          : 'Nothing new was written to ' + NOTES_NAME + '.';
        show($('dDoneCard'), wrote > 0);
        $('dDelete').disabled = !S.deletable.length;
      }
    } catch (err) {
      $('dStatus').textContent = 'Stopped: ' + (err && err.message ? err.message : String(err));
      $('run').disabled = false;
      $('preview').disabled = false;
      $('pick').disabled = false;
    } finally {
      S.busy = false;
      show($('dStop'), false);
      stopWorker();
    }
  }

  async function deskDelete() {
    if (!S.dir || !S.deletable.length || S.busy) return;
    S.busy = true;
    $('dDelete').disabled = true;
    $('dStatus').textContent = 'Deleting…';
    try {
      var outcome = await deletePictures(S.dir, S.deletable, function (progress) {
        $('dStatus').textContent = 'Deleted ' + progress.deleted + ' of ' + progress.total + ' · ' + progress.name;
      });
      $('dDoneLead').textContent = outcome.deleted.length + ' screenshot' + (outcome.deleted.length === 1 ? '' : 's') +
        ' deleted. The folder is clear and the text is in ' + NOTES_NAME + '.' +
        (outcome.failures.length ? ' ' + outcome.failures.length + ' could not be deleted and are still in the folder.' : '');
      $('dStatus').textContent = 'Finished.';
      S.deletable = [];
    } catch (err) {
      $('dStatus').textContent = 'Deleting failed: ' + (err && err.message ? err.message : String(err));
    } finally {
      S.busy = false;
    }
  }

  /* ---------- wiring ---------- */

  function wire() {
    initTheme();
    applyMode();

    $('theme').setAttribute('type', 'button');

    if (S.mode === 'phone') {
      $('openFolders').addEventListener('click', function () { $('pickFiles').click(); });
      $('openGallery').addEventListener('click', function () { $('pickGallery').click(); });

      $('pickFiles').addEventListener('change', function (event) {
        var picked = event.target.files;
        addFiles(picked);
        event.target.value = '';
      });
      $('pickGallery').addEventListener('change', function (event) {
        var picked = event.target.files;
        addFiles(picked);
        event.target.value = '';
      });

      $('clear').addEventListener('click', clearChosen);
      $('addMore').addEventListener('click', function () { $('pickFiles').click(); });
      $('read').addEventListener('click', function () { startPhoneRun(); });
      $('stop').addEventListener('click', function () {
        S.stop = true;
        $('runFile').textContent = 'Stopping after this picture. What is read is kept.';
      });
      $('save').addEventListener('click', doSave);

      initPhone().catch(function () { /* the page still works without a kept run */ });
    } else {
      $('pick').addEventListener('click', pickFolder);
      $('pickFilesDesk').addEventListener('click', function () { $('pickFiles2').click(); });
      $('pickFiles2').addEventListener('change', function (event) {
        var picked = event.target.files;
        if (picked && picked.length) {
          $('folder').textContent = picked.length + ' picture' + (picked.length === 1 ? '' : 's') + ' chosen one by one. Choose the folder instead to save and clear in place.';
          $('folder').style.color = 'var(--ink)';
        }
        event.target.value = '';
        toast('Saving in place needs the folder. Use "Choose the screenshots folder".');
      });
      $('run').addEventListener('click', function () { startDeskRun(false); });
      $('preview').addEventListener('click', function () { startDeskRun(true); });
      $('dStop').addEventListener('click', function () {
        S.stop = true;
        $('dStatus').textContent = 'Stopping after this picture…';
      });
      $('dDelete').addEventListener('click', deskDelete);
    }

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function () { /* offline copy is a bonus */ });
      });
    }
  }

  wire();

  window.__screenshotCleaner = {
    version: VERSION,
    mode: S.mode,
    runPipeline: runPipeline,
    analyse: analyse,
    entryFor: entryFor,
    readPicture: readPicture,
    phone: {
      addFiles: addFiles,
      readFiles: readPhoneFiles,
      saveNotes: saveNotesFile,
      load: phoneLoad,
      forget: phoneForget,
      state: S
    }
  };
})();
