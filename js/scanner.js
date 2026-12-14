/**
 * 浏览器端纯本地题库增量扫描解析器（零第三方依赖）
 * 支持在 iPhone Safari / Android / 桌面浏览器直接选择 .json / .docx / .txt 题库文件，
 * 自动提取题干、选项、括号/行尾/【答案】/Word黄色高亮答案，并生成题干去重指纹。
 */
window.LocalScanner = (function () {
  function normalizeLetters(str) {
    if (!str) return '';
    const up = String(str)
      .replace(/[Ａ-Ｆ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .toUpperCase();
    const set = new Set();
    for (const ch of ['A', 'B', 'C', 'D', 'E', 'F']) {
      if (up.includes(ch)) set.add(ch);
    }
    return Array.from(set).join('');
  }

  function normalizeJudge(str) {
    if (!str) return '';
    const t = String(str).trim().toUpperCase();
    if (['A', '对', '√', '正确', 'V', 'TRUE', '是'].includes(t)) return '对';
    if (['B', '错', '错误', '×', 'X', 'FALSE', '否'].includes(t)) return '错';
    return '';
  }

  function buildFingerprint(type, stem) {
    const clean = String(stem || '')
      .replace(/[（(\[【]\s*[)）\]】]/g, '')
      .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
      .toLowerCase();
    return (type || 'single') + '::' + clean;
  }

  function mapTypeLabel(type) {
    if (type === 'multiple') return '多选题';
    if (type === 'judge') return '判断题';
    if (type === 'case') return '案例/材料分析题';
    return '单选题';
  }

  async function scanFile(file, targetSubjectId, targetSubjectName) {
    const name = file.name || 'imported_bank';
    const lower = name.toLowerCase();
    const buf = await file.arrayBuffer();

    if (lower.endsWith('.json')) {
      const text = new TextDecoder('utf-8').decode(buf);
      return parseJsonBank(text, targetSubjectId, targetSubjectName);
    }

    const bytes = new Uint8Array(buf);
    const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (lower.endsWith('.docx') || isZip) {
      const paras = await extractDocxParagraphs(buf);
      return parseParagraphs(paras, targetSubjectId, targetSubjectName, name);
    }

    let text = new TextDecoder('utf-8').decode(buf);
    if ((text.match(/\uFFFD/g) || []).length > 5) {
      try {
        text = new TextDecoder('gbk').decode(buf);
      } catch (_) {}
    }
    const paras = text
      .replace(/\r/g, '\n')
      .split('\n')
      .map((l) => l.replace(/[\u00A0\u3000]/g, ' ').trim())
      .filter(Boolean)
      .map((t) => ({ text: t, hl: '' }));
    return parseParagraphs(paras, targetSubjectId, targetSubjectName, name);
  }

  function parseJsonBank(jsonText, fallbackSubjId, fallbackSubjName) {
    const parsed = JSON.parse(jsonText.trim());
    const arr = Array.isArray(parsed) ? parsed : parsed.questions || [];
    const out = [];
    arr.forEach((o, idx) => {
      if (!o || !o.stem) return;
      const type = o.type || 'single';
      const options = Array.isArray(o.options) ? o.options : [];
      if (type === 'judge' && options.length === 0) {
        options.push({ label: 'A', text: '正确（√）' }, { label: 'B', text: '错误（×）' });
      }
      const answer = String(o.answer || '').trim();
      const hasAnswer = o.has_answer !== undefined ? Boolean(o.has_answer) : Boolean(answer);
      out.push({
        id: o.id || `${fallbackSubjId}_imp_${Date.now()}_${idx + 1}`,
        subject_id: o.subject_id || fallbackSubjId,
        subject_name: o.subject_name || fallbackSubjName,
        index: o.index || idx + 1,
        type,
        type_label: o.type_label || mapTypeLabel(type),
        stem: String(o.stem).trim(),
        options,
        answer,
        has_answer: hasAnswer,
        read_only: o.read_only !== undefined ? Boolean(o.read_only) : !hasAnswer || type === 'case',
        explanation: o.explanation || '',
        chapter: o.chapter || '',
        source_paper: o.source_paper || ''
      });
    });
    return out;
  }

  /**
   * 使用浏览器原生 DecompressionStream('deflate-raw') 解压 .docx 中的 word/document.xml
   */
  async function extractDocxParagraphs(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    // Find End of Central Directory (0x06054b50)
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('无法识别的 .docx 文件结构');

    const cdEntries = view.getUint16(eocd + 10, true);
    let cdOffset = view.getUint32(eocd + 16, true);
    let xmlBytes = null;

    for (let e = 0; e < cdEntries; e++) {
      if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOffset + 10, true);
      const compSize = view.getUint32(cdOffset + 20, true);
      const nameLen = view.getUint16(cdOffset + 28, true);
      const extraLen = view.getUint16(cdOffset + 30, true);
      const commentLen = view.getUint16(cdOffset + 32, true);
      const localHdrOffset = view.getUint32(cdOffset + 42, true);

      const entryName = new TextDecoder('utf-8').decode(
        bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen)
      );

      if (entryName === 'word/document.xml') {
        const lNameLen = view.getUint16(localHdrOffset + 26, true);
        const lExtraLen = view.getUint16(localHdrOffset + 28, true);
        const dataStart = localHdrOffset + 30 + lNameLen + lExtraLen;
        const compSlice = bytes.subarray(dataStart, dataStart + compSize);

        if (method === 0) {
          xmlBytes = compSlice;
        } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
          const ds = new DecompressionStream('deflate-raw');
          const writer = ds.writable.getWriter();
          writer.write(compSlice);
          writer.close();
          const resp = new Response(ds.readable);
          xmlBytes = new Uint8Array(await resp.arrayBuffer());
        } else {
          throw new Error('当前浏览器不支持直接解压该 .docx，请转为 .json 或 .txt 导入');
        }
        break;
      }
      cdOffset += 46 + nameLen + extraLen + commentLen;
    }

    if (!xmlBytes) throw new Error('.docx 中未找到 word/document.xml');
    const xmlStr = new TextDecoder('utf-8').decode(xmlBytes);
    const doc = new DOMParser().parseFromString(xmlStr, 'application/xml');
    const pNodes = doc.getElementsByTagNameNS('*', 'p');
    const paras = [];

    for (let i = 0; i < pNodes.length; i++) {
      const p = pNodes[i];
      const rNodes = p.getElementsByTagNameNS('*', 'r');
      let full = '';
      let hl = '';
      for (let j = 0; j < rNodes.length; j++) {
        const r = rNodes[j];
        const tNodes = r.getElementsByTagNameNS('*', 't');
        let rt = '';
        for (let k = 0; k < tNodes.length; k++) rt += tNodes[k].textContent || '';
        full += rt;
        const hlNodes = r.getElementsByTagNameNS('*', 'highlight');
        if (hlNodes.length > 0) {
          const val = hlNodes[0].getAttribute('w:val') || hlNodes[0].getAttribute('val');
          if (val && val !== 'none') hl += rt;
        }
      }
      const clean = full.replace(/[\u00A0\u3000]/g, ' ').trim();
      if (clean) paras.push({ text: clean, hl: hl.trim() });
    }
    return paras;
  }

  function splitOptions(line) {
    const norm = line.replace(/[Ａ-Ｅ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    const re = /(?:(?:^|(?<=[\s；;。）)]))([A-F])(?:\s*[.．、:：]\s*|\s+|(?=[\u4e00-\u9fa5“"'《（(\d]))|(?<=[\u4e00-\u9fa5%）)])([A-F])\s*[.．、]\s*)/g;
    const matches = [];
    let m;
    while ((m = re.exec(norm)) !== null) {
      matches.push({ label: m[1] || m[2], start: m.index, end: re.lastIndex });
    }
    if (!matches.length || (matches.length === 1 && norm.trim().length <= 3)) return [];
    return matches.map((item, idx) => {
      const nextStart = idx + 1 < matches.length ? matches[idx + 1].start : norm.length;
      return {
        label: item.label,
        text: line.slice(item.end, nextStart).trim().replace(/[；;]+$/, '')
      };
    });
  }

  function extractInlineAns(text, q) {
    let s = text;
    if (q.type === 'single' || q.type === 'multiple') {
      const trail = s.match(/(?:[。.?？:：)）\]】]|_{2,}|\s{2,})\s*([A-Fa-fＡ-Ｆ](?:[\s、,，.．]*[A-Fa-fＡ-Ｆ]){0,5})\s*$/);
      if (trail) {
        const cand = normalizeLetters(trail[1]);
        if (cand) {
          if (!q.answer) q.answer = cand;
          s = s.slice(0, s.length - trail[1].length).trim();
        }
      }
      s = s.replace(/[（(【\[]\s*([A-Fa-fＡ-Ｆ][A-Fa-fＡ-Ｆ\s、,，.]*)\s*[)）】\]]/g, (full, g1) => {
        const cand = normalizeLetters(g1);
        if (cand) {
          if (!q.answer) q.answer = cand;
          return '（  ）';
        }
        return full;
      });
    } else if (q.type === 'judge') {
      s = s.replace(/[（(【\[]\s*(对|错|错误|正确|√|×|V|X)\s*[)）】\]]/gi, (full, g1) => {
        const cand = normalizeJudge(g1);
        if (cand) {
          if (!q.answer) q.answer = cand;
          return '（  ）';
        }
        return full;
      });
    }
    return s.trim();
  }

  function parseParagraphs(paras, subjId, subjName, sourceName) {
    const out = [];
    let currentType = 'single';
    let cur = null;
    let hlOpts = [];

    function flush() {
      if (!cur || !cur.stem || cur.stem.length < 4) {
        cur = null;
        return;
      }
      if (!cur.answer && hlOpts.length) {
        cur.answer = normalizeLetters(hlOpts.join(''));
      }
      if (cur.type === 'single' && cur.answer.length > 1) {
        cur.type = 'multiple';
        cur.type_label = '多选题';
      }
      if (cur.type === 'judge' && cur.options.length === 0) {
        cur.options.push({ label: 'A', text: '正确（√）' }, { label: 'B', text: '错误（×）' });
      }
      cur.has_answer = Boolean(cur.answer);
      cur.read_only = !cur.has_answer || cur.type === 'case';
      out.push(cur);
      cur = null;
      hlOpts = [];
    }

    for (const p of paras) {
      const txt = p.text;
      const qMatch = txt.match(/^(\d{1,4})\s*(?:[、,，]\s*|[.．](?!\d)\s*)(.+)$/);
      if (txt.length < 70 && !qMatch) {
        if (txt.includes('单选') || txt.includes('单项选择')) { flush(); currentType = 'single'; continue; }
        if (txt.includes('多选') || txt.includes('多项选择')) { flush(); currentType = 'multiple'; continue; }
        if (txt.includes('判断')) { flush(); currentType = 'judge'; continue; }
        if (txt.includes('案例') || txt.includes('情景') || txt.includes('情境') || txt.includes('简答')) { flush(); currentType = 'case'; continue; }
      }

      if (/^(【答案】|答案\s*[:：])/.test(txt)) {
        if (cur) {
          const rawAns = txt.replace(/^(【答案】|答案\s*[:：])\s*/, '').trim();
          cur.answer = cur.type === 'judge' ? normalizeJudge(rawAns) : normalizeLetters(rawAns);
          flush();
        }
        continue;
      }

      if (qMatch && !/^\d+[.．]\d+\s*分/.test(txt)) {
        flush();
        let body = qMatch[2].trim();
        const inlineOpts = [];
        const optIdx = body.search(/[AＡ]\s*[.．、]/);
        if ((currentType === 'single' || currentType === 'multiple') && optIdx > 4) {
          const parsed = splitOptions(body.slice(optIdx));
          if (parsed.length >= 2) {
            inlineOpts.push(...parsed);
            body = body.slice(0, optIdx).trim();
          }
        }
        cur = {
          subject_id: subjId,
          subject_name: subjName,
          type: currentType,
          type_label: mapTypeLabel(currentType),
          stem: '',
          options: inlineOpts,
          answer: '',
          explanation: '',
          chapter: '',
          source_paper: sourceName
        };
        cur.stem = extractInlineAns(body, cur);
        if (p.hl && inlineOpts.length) {
          inlineOpts.forEach((o) => {
            if (p.hl.includes(o.label) || (o.text && p.hl.includes(o.text.slice(0, 3)))) hlOpts.push(o.label);
          });
        }
        continue;
      }

      if (cur) {
        if (cur.type === 'single' || cur.type === 'multiple') {
          const opts = splitOptions(txt);
          if (opts.length) {
            cur.options.push(...opts);
            if (p.hl) {
              opts.forEach((o) => {
                if (p.hl.includes(o.label) || (o.text && p.hl.includes(o.text.slice(0, 3)))) hlOpts.push(o.label);
              });
            }
          } else if (cur.options.length) {
            cur.options[cur.options.length - 1].text += ' ' + txt;
          } else {
            cur.stem += '\n' + extractInlineAns(txt, cur);
          }
        } else {
          cur.stem += '\n' + extractInlineAns(txt, cur);
        }
      }
    }
    flush();
    return out;
  }

  return {
    normalizeLetters,
    normalizeJudge,
    buildFingerprint,
    mapTypeLabel,
    scanFile
  };
})();
