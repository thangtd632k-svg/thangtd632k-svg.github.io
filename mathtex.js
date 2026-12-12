/* Công thức toán: đọc LaTeX (dạng Gemini trả về) thành cây, rồi xuất ra
 *  - phương trình Word thật (Office Math / OMML, như Equation/MathType) qua thư viện docx,
 *  - HTML để xem trước trong app.
 * Chạy hoàn toàn trên máy, không tốn token. Hỗ trợ phần LaTeX hay gặp trong tài liệu kỹ thuật:
 * phân số, mũ, chỉ số, căn, ngoặc co giãn, chữ Hy Lạp, ký hiệu, \mathrm/\text cho đơn vị.
 */
const TEX = (() => {
  const SYM = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ',
    iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', sigma: 'σ', varsigma: 'ς',
    tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', ast: '*', star: '⋆', bullet: '•', le: '≤', leq: '≤', ge: '≥', geq: '≥',
    ll: '≪', gg: '≫', neq: '≠', ne: '≠', approx: '≈', sim: '∼', simeq: '≃', cong: '≅', equiv: '≡', propto: '∝', infty: '∞',
    partial: '∂', nabla: '∇', degree: '°', circ: '°', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
    leftrightarrow: '↔', Leftrightarrow: '⇔', uparrow: '↑', downarrow: '↓', ldots: '…', cdots: '⋯', dots: '…', vdots: '⋮',
    sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮', angle: '∠', perp: '⊥', parallel: '∥', in: '∈', notin: '∉',
    forall: '∀', exists: '∃', cup: '∪', cap: '∩', subset: '⊂', supset: '⊃', emptyset: '∅', prime: '′', hbar: 'ℏ', ell: 'ℓ',
    ohm: 'Ω', permil: '‰', textdegree: '°', diameter: 'Ø', varnothing: '∅',
    '%': '%', '#': '#', '&': '&', $: '$', _: '_', '{': '{', '}': '}', lbrace: '{', rbrace: '}', lbrack: '[', rbrack: ']',
    langle: '⟨', rangle: '⟩', vert: '|', '|': '‖', Vert: '‖', backslash: '\\', lvert: '|', rvert: '|', lfloor: '⌊', rfloor: '⌋',
    lceil: '⌈', rceil: '⌉',
  };
  const FUNCS = new Set('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh ln log lg exp min max lim sup inf det dim mod deg arg sgn'.split(' '));
  const SPACE = { ',': ' ', ':': ' ', ';': ' ', ' ': ' ', quad: ' ', qquad: '  ', '!': '', '\\': ' ', enspace: ' ', thinspace: ' ' };
  const ACC = { bar: '̅', overline: '̅', vec: '⃗', hat: '̂', widehat: '̂', dot: '̇', ddot: '̈', tilde: '̃', widetilde: '̃' };
  const IGNORE = new Set('displaystyle textstyle scriptstyle limits nolimits nonumber notag left. big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr'.split(' '));
  const DELIM = { '{': '{', '}': '}', lbrace: '{', rbrace: '}', langle: '⟨', rangle: '⟩', '|': '‖', vert: '|', Vert: '‖', lvert: '|', rvert: '|', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrack: '[', rbrack: ']' };

  function parse(src) {
    const s = String(src || '').trim().replace(/^\$\$?|\$\$?$/g, '').replace(/^\\\[|\\\]$/g, '').replace(/^\\\(|\\\)$/g, '');
    let i = 0;
    const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
    const readCmd = () => {
      i++;
      if (i >= s.length) return '';
      if (/[a-zA-Z]/.test(s[i])) { let j = i; while (j < s.length && /[a-zA-Z]/.test(s[j])) j++; const n = s.slice(i, j); i = j; return n; }
      return s[i++];
    };
    const readRaw = () => {
      ws();
      if (s[i] !== '{') return s[i++] || '';
      let d = 0, j = i;
      for (; j < s.length; j++) {
        if (s[j] === '\\') { j++; continue; }
        if (s[j] === '{') d++;
        else if (s[j] === '}' && --d === 0) break;
      }
      const r = s.slice(i + 1, j); i = j + 1; return r;
    };
    const readDelim = () => {
      ws();
      if (s[i] === '\\') { const n = readCmd(); return DELIM[n] !== undefined ? DELIM[n] : (SYM[n] || ''); }
      const c = s[i++] || '';
      return c === '.' ? '' : c;
    };
    const arg = st => {
      ws();
      if (s[i] === '{') { i++; const l = list('}', st); i++; return l; }
      const a = atom(st);
      return a ? [a] : [];
    };
    function list(end, st) {
      const out = [];
      while (i < s.length) {
        ws();
        if (i >= s.length) break;
        if (end === 'right' ? s.startsWith('\\right', i) : s[i] === end) break;
        if (s[i] === '}') { i++; continue; }
        let a = atom(st);
        if (!a) continue;
        for (;;) {
          ws();
          const c = s[i];
          if (c !== '^' && c !== '_') break;
          i++;
          const g = arg(st);
          if (c === '^') a = a.t === 'sub' && !a.sup ? { t: 'subsup', b: a.b, sub: a.sub, sup: g } : { t: 'sup', b: [a], sup: g };
          else a = a.t === 'sup' && !a.sub ? { t: 'subsup', b: a.b, sub: g, sup: a.sup } : { t: 'sub', b: [a], sub: g };
        }
        out.push(a);
      }
      return out;
    }
    function atom(st) {
      const c = s[i];
      if (c === '{') { i++; const l = list('}', st); i++; return { t: 'grp', c: l }; }
      if (c === '\\') {
        const n = readCmd();
        if (/^[dtc]?frac$/.test(n)) return { t: 'frac', n: arg(st), d: arg(st) };
        if (n === 'sqrt') { ws(); let deg = null; if (s[i] === '[') { i++; deg = list(']', st); i++; } return { t: 'sqrt', c: arg(st), deg }; }
        if (n === 'left') { const o = readDelim(); const inner = list('right', st); let cl = ''; if (s.startsWith('\\right', i)) { i += 6; cl = readDelim(); } return { t: 'delim', o, cl, c: inner }; }
        if (n === 'right') { readDelim(); return null; }
        if (/^(big|Big|bigg|Bigg)[lr]?$/.test(n)) { const d = readDelim(); return d ? { t: 'r', v: d, st } : null; }
        if (/^(text|textrm|textnormal|mbox|textit|textbf|textup)$/.test(n)) return { t: 'txt', v: readRaw().replace(/\\([%&#$_{}])/g, '$1').replace(/\\,|~/g, ' ') };
        if (/^(mathrm|rm|operatorname|mathup|mathsf|mathtt)$/.test(n)) return { t: 'grp', c: arg('plain') };
        if (/^(mathbf|boldsymbol|bm|bf)$/.test(n)) return { t: 'grp', c: arg('bold') };
        if (n === 'mathit') return { t: 'grp', c: arg('italic') };
        if (n === 'begin' || n === 'end') { readRaw(); return null; }
        if (n in ACC) return { t: 'grp', c: [...arg(st), { t: 'r', v: ACC[n], st }] };
        if (FUNCS.has(n)) return { t: 'r', v: n, st: 'plain' };
        if (n in SPACE) return SPACE[n] ? { t: 'sp', v: SPACE[n] } : null;
        if (IGNORE.has(n)) return null;
        if (n in SYM) return { t: 'r', v: SYM[n], st };
        return { t: 'r', v: n, st: 'plain' };
      }
      if (c === '^' || c === '_') { i++; const g = arg(st); return c === '^' ? { t: 'sup', b: [], sup: g } : { t: 'sub', b: [], sub: g }; }
      if (/[0-9]/.test(c)) {
        let j = i + 1;
        while (j < s.length && (/[0-9]/.test(s[j]) || (/[.,]/.test(s[j]) && /[0-9]/.test(s[j + 1] || '')))) j++;
        const v = s.slice(i, j); i = j; return { t: 'r', v, st };
      }
      i++;
      if (c === '&') return null;
      if (c === '~') return { t: 'sp', v: ' ' };
      if (c === '-') return { t: 'r', v: '−', st };
      if (c === "'") return { t: 'r', v: '′', st };
      return { t: 'r', v: c, st };
    }
    return norm(list(null, undefined));
  }

  // Gộp nhóm {…} vào danh sách cha; nối các đoạn chữ liền nhau cùng kiểu (dấu nối như ̅ bám vào ký tự trước)
  function norm(l) {
    const out = [];
    for (const n of l || []) {
      if (n.t === 'grp') { out.push(...norm(n.c)); continue; }
      const m = { ...n };
      for (const k of ['b', 'c', 'n', 'd', 'sup', 'sub', 'deg']) if (Array.isArray(m[k])) m[k] = norm(m[k]);
      if (m.t === 'sp') m.st = 'plain';
      const last = out[out.length - 1];
      if (last && (m.t === 'r' || m.t === 'sp') && (last.t === 'r' || last.t === 'sp') && (last.st || '') === (m.st || '')) { last.v += m.v; last.t = 'r'; continue; }
      if (m.t === 'sp') m.t = 'r';
      out.push(m);
    }
    return out;
  }

  /* ---------- Word (OMML qua thư viện docx) ---------- */
  function toDocx(l, D) {
    const run = (text, st) => new D.MathRun(st && st !== 'normal' ? { text, style: st } : text);
    const sub = x => { const r = toDocx(x, D); return r.length ? r : [run('​')]; };
    const BR = { '()': 'MathRoundBrackets', '[]': 'MathSquareBrackets', '{}': 'MathCurlyBrackets', '⟨⟩': 'MathAngledBrackets' };
    const out = [];
    for (const n of l) {
      switch (n.t) {
        case 'r': out.push(run(n.v, n.st)); break;
        case 'txt': out.push(new D.MathRun({ text: n.v, normalText: true })); break;
        case 'frac': out.push(new D.MathFraction({ numerator: sub(n.n), denominator: sub(n.d) })); break;
        case 'sup': out.push(new D.MathSuperScript({ children: sub(n.b), superScript: sub(n.sup) })); break;
        case 'sub': out.push(new D.MathSubScript({ children: sub(n.b), subScript: sub(n.sub) })); break;
        case 'subsup': out.push(new D.MathSubSuperScript({ children: sub(n.b), subScript: sub(n.sub), superScript: sub(n.sup) })); break;
        case 'sqrt': out.push(new D.MathRadical(n.deg && n.deg.length ? { children: sub(n.c), degree: sub(n.deg) } : { children: sub(n.c) })); break;
        case 'delim': {
          const cls = BR[n.o + n.cl];
          if (cls && D[cls]) out.push(new D[cls]({ children: sub(n.c) }));
          else { if (n.o) out.push(run(n.o)); out.push(...toDocx(n.c, D)); if (n.cl) out.push(run(n.cl)); }
          break;
        }
      }
    }
    return out;
  }
  const docxMath = (src, D) => new D.Math({ children: toDocx(parse(src), D) });

  /* ---------- HTML xem trước ---------- */
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tall = l => l.some(n => n.t === 'frac' || (n.t === 'delim' && tall(n.c)) || ((n.t === 'sup' || n.t === 'sub' || n.t === 'subsup') && tall(n.b)));
  function runHtml(v, st) {
    const ops = h => h.replace(/(=|\+|−|±|×|·|\*|≤|≥|≠|≈|&lt;|&gt;|→|⇒)/g, '<span class="m-op">$1</span>');
    if (st === 'plain') return `<span class="m-up">${ops(esc(v))}</span>`;
    if (st === 'bold') return `<b>${ops(esc(v))}</b>`;
    // Chữ cái nghiêng như phương trình Word; số và dấu đứng; dấu phép tính có khoảng cách hai bên
    return ops(esc(v).replace(/(\p{L}[̀-ͯ⃗]*)+/gu, m => `<i>${m}</i>`));
  }
  function toHtml(l) {
    let h = '';
    for (const n of l) {
      switch (n.t) {
        case 'r': h += runHtml(n.v, n.st); break;
        case 'txt': h += `<span class="m-up">${esc(n.v)}</span>`; break;
        case 'frac': h += `<span class="m-frac"><span class="m-num">${toHtml(n.n)}</span><span class="m-den">${toHtml(n.d)}</span></span>`; break;
        case 'sup': h += `${toHtml(n.b)}<sup>${toHtml(n.sup)}</sup>`; break;
        case 'sub': h += `${toHtml(n.b)}<sub>${toHtml(n.sub)}</sub>`; break;
        case 'subsup': h += `${toHtml(n.b)}<span class="m-ss"><sup>${toHtml(n.sup)}</sup><sub>${toHtml(n.sub)}</sub></span>`; break;
        case 'sqrt': h += `${n.deg && n.deg.length ? `<sup class="m-deg">${toHtml(n.deg)}</sup>` : ''}<span class="m-sqrt">√</span><span class="m-rad">${toHtml(n.c)}</span>`; break;
        case 'delim': {
          const big = tall(n.c) ? ' m-big' : '';
          h += `<span class="m-dl${big}">${n.o ? `<span class="m-d">${esc(n.o)}</span>` : ''}${toHtml(n.c)}${n.cl ? `<span class="m-d">${esc(n.cl)}</span>` : ''}</span>`;
          break;
        }
      }
    }
    return h;
  }
  const html = src => { try { return toHtml(parse(src)); } catch { return esc(src); } };

  // Văn bản có công thức nằm trong câu, viết dạng \( … \)
  const INLINE = /\\\(([\s\S]+?)\\\)/g;
  function split(text) {
    const out = [];
    let k = 0, m;
    const t = String(text || '');
    INLINE.lastIndex = 0;
    while ((m = INLINE.exec(t))) {
      if (m.index > k) out.push({ math: false, v: t.slice(k, m.index) });
      out.push({ math: true, v: m[1] });
      k = m.index + m[0].length;
    }
    if (k < t.length) out.push({ math: false, v: t.slice(k) });
    return out;
  }
  const hasInline = text => /\\\([\s\S]+?\\\)/.test(String(text || ''));
  const inlineHtml = text => split(text).map(p => p.math ? `<span class="math">${html(p.v)}</span>` : esc(p.v).replace(/\n/g, '<br>')).join('');

  return { parse, toDocx, docxMath, html, split, hasInline, inlineHtml };
})();
