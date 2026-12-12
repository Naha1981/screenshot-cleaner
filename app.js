/* Screenshot Cleaner
 * Reads the screenshots in a folder, writes their text into one running text
 * file in that same folder, and only then offers to delete the pictures.
 * Everything runs in this tab. Nothing is uploaded.
 */
(function () {
  'use strict';

  var VERSION = '1.1.0';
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
   * The phone page
   * ------------------------------------------------------------------ */

  var phoneState = { files: [], busy: false, stop: false, notes: '', count: 0, savedUrl: '' };

  function phoneSetBusy(busy) {
    phoneState.busy = busy;
    $('phonePick').disabled = busy;
    $('phoneClear').disabled = busy;
    $('phoneRead').disabled = busy || !phoneState.files.length;
    $('phoneSave').disabled = busy || !String(phoneState.notes || '').trim();
    $('phoneForget').disabled = busy;
    $('phoneStop').classList.toggle('hide', !busy);
  }

  function phoneChosenText() {
    var box = $('phoneChosen');
    var count = phoneState.files.length;
    box.innerHTML = '';
    if (!count) {
      box.textContent = 'No screenshots chosen yet.';
      box.classList.add('empty');
    } else {
      box.classList.remove('empty');
      var lead = document.createElement('div');
      lead.textContent = count + ' screenshot' + (count === 1 ? '' : 's') + ' chosen:';
      box.appendChild(lead);
      phoneState.files.slice(0, 6).forEach(function (file) {
        var row = document.createElement('div');
        row.className = 'name';
        row.textContent = file.name;
        box.appendChild(row);
      });
      if (count > 6) {
        var more = document.createElement('div');
        more.className = 'muted';
        more.textContent = 'and ' + (count - 6) + ' more';
        box.appendChild(more);
      }
    }
    $('phoneClearRow').classList.toggle('hide', !count || phoneState.busy);
  }

  var PHONE_IMAGE_RE = /\.(png|jpe?g|webp|heic|heif|gif|bmp|avif)$/i;

  // Picking again adds to the list instead of throwing away the first choice.
  function addPhoneFiles(list) {
    var all = Array.prototype.slice.call(list || []).filter(Boolean);
    var incoming = all.filter(function (file) {
      return /^image\//i.test(file.type || '') || PHONE_IMAGE_RE.test(file.name || '') || IMAGE_RE.test(file.name || '');
    });
    var notPictures = all.length - incoming.length;
    var seen = {};
    phoneState.files.forEach(function (file) {
      seen[file.name + '|' + file.size + '|' + (file.lastModified || 0)] = true;
    });
    var added = 0;
    incoming.forEach(function (file) {
      var key = file.name + '|' + file.size + '|' + (file.lastModified || 0);
      if (seen[key]) return;
      seen[key] = true;
      phoneState.files.push(file);
      added++;
    });
    if (all.length) {
      $('phonePick').value = '';
      $('phonePickFiles').value = '';
    }
    phoneChosenText();
    phoneSetBusy(phoneState.busy);
    if (notPictures > 0) {
      var note = $('phoneChosen');
      var line = document.createElement('div');
      line.className = 'muted';
      line.textContent = notPictures + ' file' + (notPictures === 1 ? ' was' : 's were') + ' not a picture, so ' + (notPictures === 1 ? 'it was' : 'they were') + ' left out.';
      note.appendChild(line);
    }
    return added;
  }

  function phoneShowSaved(detail) {
    var box = $('phoneSaved');
    box.classList.remove('empty');
    box.textContent = detail;
  }

  function phoneSavedBox(count, url) {
    var box = $('phoneSavedBox');
    box.innerHTML = '';
    box.classList.remove('hide');

    var where = document.createElement('p');
    where.innerHTML = '<strong>Saved to your Downloads folder.</strong> Look for the download arrow at the top of the screen, or a notification saying the download finished, and tap it. Later you can open your Files app, tap <strong>Downloads</strong>, then tap <code>' + NOTES_NAME + '</code>.';
    box.appendChild(where);

    var open = document.createElement('p');
    var link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Open the notes file now';
    open.appendChild(link);
    box.appendChild(open);

    var about = document.createElement('p');
    about.className = 'muted';
    about.textContent = 'It holds ' + count + ' entr' + (count === 1 ? 'y' : 'ies') + '. If your phone already had a file called ' + NOTES_NAME + ', this one may have been saved as "Screenshot notes (1).txt". The newest file has the most entries.';
    box.appendChild(about);
  }

  function resetPhoneRunUi() {
    $('progressCard').classList.remove('hide');
    $('previewCard').classList.add('hide');
    $('outcome').innerHTML = '';
    $('log').innerHTML = '';
    $('progressTitle').textContent = 'Reading your screenshots';
    $('status').textContent = 'Starting…';
    $('bar').style.width = '0%';
    $('progressCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function startPhoneRun() {
    if (phoneState.busy || !phoneState.files.length) return;
    resetPhoneRunUi();
    phoneState.stop = false;
    phoneSetBusy(true);
    var total = phoneState.files.length;
    var count = 0;
    var started = Date.now();

    try {
      var outcome = await readPhoneFiles(phoneState.files, {
        shouldStop: function () { return phoneState.stop; },
        onEvent: function (event) {
          if (event.type === 'found') {
            $('status').textContent = total
              ? 'Found ' + total + ' screenshot' + (total === 1 ? '' : 's') + '. Reading the first one now.'
              : 'There is nothing to read yet.';
          } else if (event.type === 'resume') {
            $('status').textContent = event.count + ' from an earlier run are kept. Carrying on from there.';
          } else if (event.type === 'ocr') {
            $('status').textContent = 'Reading ' + event.name + ' (' + Math.min(count + 1, total) + ' of ' + total + '). Inside this picture: ' + Math.round((event.progress || 0) * 100) + '%.';
          } else if (event.type === 'item') {
            if (event.status === 'reading') {
              $('status').textContent = 'Reading ' + event.name + ' (' + Math.min(count + 1, total) + ' of ' + total + ')…';
            } else {
              count++;
              setProgress(count, total);
              logRow(event.name, event.status, event.reason);
              var seconds = Math.round((Date.now() - started) / 1000);
              var each = seconds / Math.max(1, count);
              var left = Math.max(0, Math.round(each * (total - count)));
              $('status').textContent = count + ' of ' + total + ' done, ' + seconds + ' seconds so far' +
                (total - count > 0 ? ', about ' + (left < 60 ? left + ' seconds' : Math.round(left / 60) + ' minutes') + ' to go.' : '.');
              if (event.keptOnPhone === false) {
                $('status').textContent += ' (This phone would not store the running notes, so keep the page open.)';
              }
            }
          } else if (event.type === 'done') {
            finishPhoneRun(event);
          }
        }
      });
      phoneState.notes = outcome.notes;
      phoneState.count = outcome.count;
      return outcome;
    } catch (err) {
      $('outcome').appendChild(banner('bad', ['Something went wrong: ' + (err && err.message ? err.message : String(err))]));
      $('status').textContent = 'Stopped because of an error.';
    } finally {
      phoneSetBusy(false);
      // The reading engine takes memory on a phone, so it goes away once the
      // run is over. It loads from the saved copy next time.
      stopWorker();
    }
  }

  function finishPhoneRun(event) {
    setProgress(event.total, event.total);
    var box = $('outcome');
    box.innerHTML = '';

    var lines = [];
    if (event.written) {
      lines.push('Read <strong>' + event.written + '</strong> screenshot' + (event.written === 1 ? '' : 's') +
        ' and added ' + (event.written === 1 ? 'it' : 'them') + ' to <strong>' + NOTES_NAME + '</strong>.');
    } else if (event.skipped) {
      lines.push('Nothing new to read: ' + event.skipped + ' were already in the notes from an earlier run.');
    } else {
      lines.push('No text could be read from the screenshots you chose, so the notes file is empty.');
    }
    if (event.skipped && event.written) {
      lines.push(event.skipped + ' were already in the notes from an earlier run and were not read again.');
    }
    if (event.failed.length) {
      lines.push('Left alone because no text could be read: ' + event.failed.map(function (f) { return f.name; }).join(', ') + '. Nothing was deleted.');
    }
    if (event.stopped) {
      lines.push('You stopped it early. What was read is kept on this phone, so choosing the rest later carries on from here.');
    }
    box.appendChild(banner(event.written || event.skipped ? 'ok' : 'warn', lines));

    var count = event.count || 0;
    var read = event.results || [];
    if (count) {
      phoneShowSaved(count + ' entr' + (count === 1 ? 'y' : 'ies') + ' ready. Tap Save the notes file to put it in your Downloads folder.');
      $('phoneForgetRow').classList.remove('hide');
      $('phoneForgetHint').style.display = '';

      var row = document.createElement('div');
      row.className = 'row';
      var save = document.createElement('button');
      save.type = 'button';
      save.textContent = 'Save the notes file';
      save.addEventListener('click', phoneDoSave);
      row.appendChild(save);
      box.appendChild(row);
    }
    if (read.length) {
      var card = $('previewCard');
      card.classList.remove('hide');
      card.querySelector('h2.section').textContent = 'What it read from your screenshots';
      $('previewLead').textContent = 'Check the text below. It is the same text that goes into ' + NOTES_NAME + '.';
      var entries = $('previewEntries');
      entries.innerHTML = '';
      read.forEach(function (result) {
        entries.appendChild(renderEntry(result, result.size ? sizeText(result.size) : ''));
      });
    } else {
      $('previewCard').classList.add('hide');
    }
    $('status').textContent = event.stopped ? 'Stopped.' : 'Finished reading.';
    phoneSetBusy(false);
    if (count) $('outcome').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function phoneDoSave() {
    var text = String(phoneState.notes || '');
    if (!text.trim() || phoneState.busy) return;
    var url = saveNotesFile(text);
    phoneState.savedUrl = url;
    var entries = (text.match(/^File: /gm) || []).length;
    phoneState.count = entries || phoneState.count;
    phoneShowSaved('Saved. ' + NOTES_NAME + ' is in your phone\'s Downloads folder.');
    phoneSavedBox(phoneState.count, url);
    var box = $('outcome');
    box.innerHTML = '';
    box.appendChild(banner('ok', [
      '<strong>' + NOTES_NAME + ' was saved to your Downloads folder.</strong> Tap the download arrow at the top of the screen, or the notification, to open it. ' +
      'The photos are still in your Gallery. This page cannot delete them, so use the two steps below when you are ready.'
    ]));
    $('phoneSavedBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function phoneDoForget() {
    if (phoneState.busy) return;
    var ok = window.confirm('Start a new notes file? What was read on this phone is forgotten, so the next file begins empty. A notes file you already saved stays in Downloads.');
    if (!ok) return;
    await phoneForget();
    phoneState.notes = '';
    phoneState.count = 0;
    phoneState.savedUrl = '';
    phoneState.files = [];
    $('phoneSaved').textContent = 'Not saved yet.';
    $('phoneSaved').classList.add('empty');
    $('phoneSavedBox').classList.add('hide');
    $('phoneSavedBox').innerHTML = '';
    $('phoneForgetRow').classList.add('hide');
    $('phoneForgetHint').style.display = 'none';
    $('previewCard').classList.add('hide');
    $('progressCard').classList.add('hide');
    $('outcome').innerHTML = '';
    $('log').innerHTML = '';
    $('bar').style.width = '0%';
    phoneChosenText();
    phoneSetBusy(false);
  }

  async function initPhone() {
    var kept = await phoneLoad();
    if (kept && kept.notes && kept.count) {
      phoneState.notes = kept.notes;
      phoneState.count = kept.count;
      phoneShowSaved(kept.count + ' screenshot' + (kept.count === 1 ? '' : 's') + ' already read on this phone and kept. Choose more to add to them, or save the notes file now.');
      $('phoneForgetRow').classList.remove('hide');
      $('phoneForgetHint').style.display = '';
    }
    phoneChosenText();
    phoneSetBusy(false);
  }

  /* ------------------------------------------------------------------ *
   * The page
   * ------------------------------------------------------------------ */

  var $ = function (id) { return document.getElementById(id); };
  var state = {
    dir: null,
    dirName: '',
    busy: false,
    stop: false,
    deletable: [],
    notesExist: false
  };

  function setBusy(busy) {
    state.busy = busy;
    $('pick').disabled = busy;
    $('preview').disabled = busy || !state.dir;
    $('run').disabled = busy || !state.dir;
    $('stop').classList.toggle('hide', !busy);
  }

  function showFolder() {
    var box = $('folder');
    if (state.dir) {
      box.textContent = 'Folder chosen: ' + state.dirName;
      box.classList.remove('empty');
    } else {
      box.textContent = 'No folder chosen yet.';
      box.classList.add('empty');
    }
  }

  function logRow(name, status, reason) {
    var list = $('log');
    var li = document.createElement('li');
    var tag = document.createElement('span');
    tag.className = 'tag ' + status;
    tag.textContent = {
      reading: 'reading',
      saved: 'saved',
      'would-save': 'would save',
      failed: 'left alone',
      skipped: 'already saved'
    }[status] || status;
    var label = document.createElement('span');
    label.className = 'name';
    label.textContent = name + (reason ? ' — ' + reason : '');
    li.appendChild(tag);
    li.appendChild(label);
    list.appendChild(li);
    if (list.children.length > 400) list.removeChild(list.firstChild);
  }

  function setProgress(done, total) {
    var percent = total ? Math.round((done / total) * 100) : 0;
    $('bar').style.width = percent + '%';
  }

  function fieldRows(result) {
    var rows = [];
    if (result.fields.amounts.length) rows.push(['Amount', result.fields.amounts.join('  |  ')]);
    if (result.fields.dates.length) rows.push(['Date', result.fields.dates.join('  |  ')]);
    if (result.fields.times.length) rows.push(['Time', result.fields.times.join('  |  ')]);
    if (result.fields.refs.length) rows.push(['Reference', result.fields.refs.join('  |  ')]);
    if (result.fields.names.length) rows.push(['Name', result.fields.names.join('  |  ')]);
    if (result.fields.urls.length) rows.push(['Link', result.fields.urls.join('  |  ')]);
    return rows;
  }

  function renderEntry(result, size) {
    var wrap = document.createElement('div');
    wrap.className = 'entry';

    var head = document.createElement('div');
    head.className = 'head';
    var type = document.createElement('span');
    type.className = 'type';
    type.textContent = result.label + (result.sure ? '' : ' (best guess)');
    var file = document.createElement('span');
    file.className = 'file';
    file.textContent = result.file + (size ? ' · ' + size : '');
    head.appendChild(type);
    head.appendChild(file);
    wrap.appendChild(head);

    var summary = document.createElement('p');
    summary.className = 'summary';
    summary.textContent = result.summary || '(no clear summary line found)';
    wrap.appendChild(summary);

    var rows = fieldRows(result);
    if (rows.length) {
      var dl = document.createElement('dl');
      rows.forEach(function (row) {
        var dt = document.createElement('dt');
        dt.textContent = row[0];
        var dd = document.createElement('dd');
        dd.textContent = row[1];
        dl.appendChild(dt);
        dl.appendChild(dd);
      });
      wrap.appendChild(dl);
    }

    var details = document.createElement('details');
    var sum = document.createElement('summary');
    sum.textContent = 'The full text read from this picture';
    var pre = document.createElement('pre');
    pre.textContent = result.text;
    details.appendChild(sum);
    details.appendChild(pre);
    wrap.appendChild(details);
    return wrap;
  }

  function banner(kind, lines) {
    var box = document.createElement('div');
    box.className = 'banner ' + kind;
    lines.forEach(function (line) {
      var p = document.createElement('p');
      p.innerHTML = line;
      box.appendChild(p);
    });
    return box;
  }

  async function pickFolder() {
    if (!window.showDirectoryPicker) {
      $('outcome').appendChild(banner('bad', [
        'This browser cannot open a folder. Open this page in <strong>Chrome</strong> or <strong>Edge</strong> on a computer and try again.'
      ]));
      return;
    }
    try {
      var dir = await window.showDirectoryPicker({ id: 'screenshot-cleaner', mode: 'readwrite', startIn: 'pictures' });
      var permission = await dir.requestPermission({ mode: 'readwrite' });
      if (permission !== 'granted') {
        $('outcome').appendChild(banner('warn', ['Chrome did not allow changes in that folder, so pictures could not be deleted afterwards. Choose it again and press Allow.']));
      }
      state.dir = dir;
      state.dirName = dir.name;
      state.deletable = [];
      $('deleteCard').classList.add('hide');
      $('previewCard').classList.add('hide');
      $('outcome').innerHTML = '';
      showFolder();
      setBusy(false);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      $('outcome').appendChild(banner('bad', ['The folder could not be opened: ' + (err && err.message ? err.message : String(err))]));
    }
  }

  function resetRunUi(title) {
    $('progressCard').classList.remove('hide');
    $('previewCard').classList.add('hide');
    $('deleteCard').classList.add('hide');
    $('outcome').innerHTML = '';
    $('log').innerHTML = '';
    $('progressTitle').textContent = title;
    $('status').textContent = 'Starting…';
    $('bar').style.width = '0%';
  }

  async function startRun(dryRun) {
    if (!state.dir || state.busy) return;
    resetRunUi(dryRun ? 'Previewing' : 'Reading the screenshots');
    setBusy(true);
    state.stop = false;
    var total = 0;
    var count = 0;
    var started = Date.now();

    try {
      var outcome = await runPipeline(state.dir, {
        dryRun: dryRun,
        shouldStop: function () { return state.stop; },
        onEvent: function (event) {
          if (event.type === 'scan') {
            $('status').textContent = 'Looking in the folder…';
          } else if (event.type === 'found') {
            total = event.total;
            if (!total) {
              $('status').textContent = 'There are no pictures in that folder.';
            } else {
              $('status').textContent = 'Found ' + total + ' picture' + (total === 1 ? '' : 's') + '. Reading the first one now. This is the slow part.';
            }
          } else if (event.type === 'ocr') {
            var percent = Math.round((event.progress || 0) * 100);
            $('status').textContent = 'Reading ' + event.name + ' (' + (count + 1) + ' of ' + total + '). Inside this picture: ' + percent + '%.';
          } else if (event.type === 'item') {
            if (event.status === 'reading') {
              $('status').textContent = 'Reading ' + event.name + ' (' + (count + 1) + ' of ' + total + ')…';
            } else {
              count++;
              setProgress(count, total);
              logRow(event.name, event.status, event.reason);
              var seconds = Math.round((Date.now() - started) / 1000);
              $('status').textContent = count + ' of ' + total + ' done, ' + seconds + ' seconds so far.';
            }
          } else if (event.type === 'done') {
            finishRun(event, dryRun);
          }
        }
      });
      return outcome;
    } catch (err) {
      $('outcome').appendChild(banner('bad', ['Something went wrong: ' + (err && err.message ? err.message : String(err))]));
      $('status').textContent = 'Stopped because of an error.';
    } finally {
      setBusy(false);
      if (dryRun) await stopWorker();
    }
  }

  function finishRun(event, dryRun) {
    setProgress(event.total, event.total);
    var box = $('outcome');
    box.innerHTML = '';

    if (!event.total) {
      $('status').textContent = 'Nothing to do.';
      box.appendChild(banner('warn', [
        'There are no .png, .jpg or .jpeg pictures in that folder.',
        'If the screenshots are somewhere else, press <strong>Choose screenshots folder</strong> and pick the right one.'
      ]));
      return;
    }

    var lines = [];
    if (dryRun) {
      lines.push('Preview finished. <strong>Nothing was written and nothing was deleted.</strong>');
      lines.push(event.saved + ' of ' + event.total + ' pictures could be read. ' +
        (event.failed.length ? event.failed.length + ' would be left alone.' : 'All of them would be saved.'));
    } else {
      lines.push('Done. ' + event.written + ' picture' + (event.written === 1 ? '' : 's') + ' written into <strong>' + NOTES_NAME + '</strong> in the same folder.');
      if (event.alreadySaved) lines.push(event.alreadySaved + ' were already in the notes from an earlier run.');
      if (event.stopped) lines.push('You stopped it early, so the rest were not read. Nothing was deleted.');
    }
    if (event.failed.length) {
      lines.push('Left alone because no text could be read from ' + event.failed.length + ' picture' + (event.failed.length === 1 ? '' : 's') + ': ' + event.failed.map(function (f) { return f.name; }).join(', ') + '.');
    }
    box.appendChild(banner(dryRun ? 'ok' : 'ok', lines));

    if (dryRun) {
      $('status').textContent = 'Preview finished. Nothing changed.';
      var card = $('previewCard');
      card.classList.remove('hide');
      $('previewLead').textContent = 'This is what would go into ' + NOTES_NAME + '. The pictures stay exactly where they are.';
      var entries = $('previewEntries');
      entries.innerHTML = '';
      (event.results || []).forEach(function (result) {
        entries.appendChild(renderEntry(result, result.size ? sizeText(result.size) : ''));
      });
      return;
    }

    $('status').textContent = 'Finished reading.';
    if (event.deletable && event.deletable.length) {
      state.deletable = event.deletable;
      var deleteCard = $('deleteCard');
      deleteCard.classList.remove('hide');
      $('deleteLead').innerHTML = event.deletable.length + ' picture' + (event.deletable.length === 1 ? ' has' : 's have') +
        ' been read and written into <code>' + NOTES_NAME + '</code>, and the file was checked afterwards. Deleting them now is safe: the text stays.';
      var button = $('delete');
      button.disabled = false;
      button.textContent = 'Delete ' + event.deletable.length + ' screenshot' + (event.deletable.length === 1 ? '' : 's');
      $('deleteStatus').textContent = '';
      deleteCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  async function doDelete() {
    if (!state.dir || state.busy || !state.deletable.length) return;
    var names = state.deletable.slice();
    setBusy(true);
    $('delete').disabled = true;
    $('deleteStatus').textContent = 'Deleting…';
    try {
      var result = await deletePictures(state.dir, names, function (progress) {
        $('deleteStatus').textContent = progress.ok
          ? 'Deleted ' + progress.deleted + ' of ' + progress.total + '…'
          : 'Could not delete ' + progress.name + ', carrying on…';
      });
      state.deletable = [];
      $('deleteStatus').textContent = result.deleted.length + ' of ' + names.length + ' deleted.';
      var box = $('outcome');
      box.innerHTML = '';
      var lines = ['<strong>' + result.deleted.length + ' screenshot' + (result.deleted.length === 1 ? '' : 's') + ' deleted.</strong> The folder is clear and the text is in ' + NOTES_NAME + '.'];
      if (result.failures.length) {
        lines.push(result.failures.length + ' could not be deleted: ' + result.failures.map(function (f) { return f.name; }).join(', ') + '. They are still in the folder.');
      }
      box.appendChild(banner('ok', lines));
      $('delete').textContent = 'Nothing left to delete';
      $('deleteLead').textContent = 'All the pictures that were read have been deleted.';
    } catch (err) {
      $('deleteStatus').textContent = 'Deleting failed: ' + (err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
      $('delete').disabled = true;
    }
  }

  // A phone has no folder picker, so it gets the Gallery path. On a computer
  // the folder path is exactly what it always was.
  function pickMode() {
    var forced = '';
    try { forced = String(new URLSearchParams(location.search).get('mode') || ''); }
    catch (err) { forced = ''; }
    if (forced === 'phone' || forced === 'desktop') return forced;
    var ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) return 'phone';
    if (/iPhone|iPod|iPad/i.test(ua)) return 'phone';
    if (/Mobile/i.test(ua)) return 'phone';
    if (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua)) return 'phone';
    return 'desktop';
  }

  var MODE = pickMode();

  function applyMode() {
    var desktop = $('desktopApp');
    var mobile = $('phoneApp');
    if (!desktop || !mobile) {
      // An older page without the phone markup: leave the folder page alone.
      document.documentElement.setAttribute('data-mode', 'desktop');
      return false;
    }
    var phone = MODE === 'phone';
    desktop.classList.toggle('hide', phone);
    mobile.classList.toggle('hide', !phone);
    $('fineDesktop').classList.toggle('hide', phone);
    $('finePhone').classList.toggle('hide', !phone);
    $('phoneDeleteCard').classList.toggle('hide', !phone);
    document.documentElement.setAttribute('data-mode', MODE);
    return true;
  }

  var MODE_READY = applyMode();

  if (MODE === 'phone' && MODE_READY && $('phonePick') && $('phonePickFiles')) {
    $('phonePick').addEventListener('change', function (event) { addPhoneFiles(event.target.files); });
    $('phonePickFiles').addEventListener('change', function (event) { addPhoneFiles(event.target.files); });
    $('phoneClear').addEventListener('click', function () {
      if (phoneState.busy) return;
      phoneState.files = [];
      $('phonePick').value = '';
      phoneChosenText();
      phoneSetBusy(false);
    });
    $('phoneRead').addEventListener('click', function () { startPhoneRun(); });
    $('phoneStop').addEventListener('click', function () {
      phoneState.stop = true;
      $('status').textContent = 'Stopping after this picture. What is read so far is kept.';
    });
    $('phoneSave').addEventListener('click', phoneDoSave);
    $('phoneForget').addEventListener('click', function () { phoneDoForget(); });
    initPhone().catch(function () { /* the page still works without the kept run */ });
  } else {
    $('pick').addEventListener('click', pickFolder);
    $('preview').addEventListener('click', function () { startRun(true); });
    $('run').addEventListener('click', function () { startRun(false); });
    $('stop').addEventListener('click', function () {
      state.stop = true;
      $('status').textContent = 'Stopping after this picture…';
    });
    $('delete').addEventListener('click', doDelete);

    if (!window.showDirectoryPicker) {
      $('outcome').appendChild(banner('warn', [
        'This browser cannot open a folder. Open this page in <strong>Chrome</strong> or <strong>Edge</strong> on a computer.'
      ]));
    }
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* offline copy is a bonus */ });
    });
  }

  window.__screenshotCleaner = {
    version: VERSION,
    mode: MODE,
    runPipeline: runPipeline,
    deletePictures: deletePictures,
    analyse: analyse,
    classify: classify,
    summarise: summarise,
    findAmounts: findAmounts,
    findDates: findDates,
    findRefs: findRefs,
    savedKeysFrom: savedKeysFrom,
    entryFor: entryFor,
    notesHeader: notesHeader,
    notesName: NOTES_NAME,
    startWorker: startWorker,
    stopWorker: stopWorker,
    readPicture: readPicture,
    prepareCanvas: prepareCanvas,
    state: state,
    ui: { startRun: startRun, doDelete: doDelete, renderEntry: renderEntry, finishRun: finishRun },
    phone: {
      readFiles: readPhoneFiles,
      saveNotes: saveNotesFile,
      addFiles: addPhoneFiles,
      load: phoneLoad,
      forget: phoneForget,
      header: notesHeaderPhone,
      sort: sortPictures,
      state: phoneState,
      start: startPhoneRun
    }
  };
})();
