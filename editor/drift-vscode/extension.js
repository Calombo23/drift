// Mistakes while you type, names while you write, and what a name means when the mouse rests on it
'use strict';
const vscode = require('vscode'), path = require('path'), fs = require('fs'), { Worker } = require('worker_threads');
const WORDS = require('./words.js');
const KEYWORDS = 'use const enum struct var own shared table startup fn if then else each in to upto while return stop skip end and or not yes no parallel search tune follow when is raw test'.split(' ');
let worker, asked = 0, marks;
const waiting = new Map(), known = new Map(), latest = new Map(), timers = new Map(), shown = new Map();

const ask = (file, text) => new Promise(done => {
  if (!worker) {
    worker = new Worker(path.join(__dirname, 'worker.js')); worker.unref();
    const gone = () => { worker = null; for (const f of waiting.values()) f({}); waiting.clear(); };
    worker.on('message', m => { waiting.get(m.id)?.(m); waiting.delete(m.id); }); worker.on('error', gone); worker.on('exit', gone);
  }
  waiting.set(++asked, done); worker.postMessage({ id: asked, file, text });
});
const isDrift = d => d.languageId === 'drift' && d.uri.scheme === 'file';

async function look(doc) {
  if (!isDrift(doc)) return;
  const key = doc.uri.toString(), turn = (latest.get(key) ?? 0) + 1; latest.set(key, turn);
  const { info, error } = await ask(doc.uri.fsPath, doc.getText());
  if (error) console.error('Drift:', error);
  if (!info || latest.get(key) !== turn) return; // something newer was typed
  // While there is a mistake in the way a file is written, its names are unknown: keep the last ones
  const before = known.get(key); known.set(key, info.names.length || !before ? info : { ...before, problems: info.problems });
  const files = new Map([[key, []]]), here = path.basename(doc.uri.fsPath);
  for (const p of info.problems) {
    const uri = p.file === here ? doc.uri : vscode.Uri.file(path.join(path.dirname(doc.uri.fsPath), p.file)), k = uri.toString();
    if (p.file !== here && !fs.existsSync(uri.fsPath)) continue;
    const d = new vscode.Diagnostic(new vscode.Range(p.line - 1, p.from ?? 0, p.line - 1, Math.max(p.to ?? 1, (p.from ?? 0) + 1)), p.text, vscode.DiagnosticSeverity.Error);
    d.source = 'drift'; if (p.instead) d.code = `use ${p.instead}`;
    if (!files.has(k)) files.set(k, []); files.get(k).push(d);
  }
  for (const k of shown.get(key) ?? []) if (!files.has(k)) marks.delete(vscode.Uri.parse(k));
  for (const [k, l] of files) marks.set(vscode.Uri.parse(k), l);
  shown.set(key, [...files.keys()]);
}
const soon = doc => { const k = doc.uri.toString(); clearTimeout(timers.get(k)); timers.set(k, setTimeout(() => look(doc), 250)); };

// The nearest thing with this name: first one made above this line in the same function, then those from the top of a file
function meaning(doc, line, word) {
  const info = known.get(doc.uri.toString()); if (!info) return null;
  const file = path.basename(doc.uri.fsPath); let start = line; while (start > 0 && !/^\S/.test(doc.lineAt(start).text.replace(/^(end|#).*/, ' '))) start--;
  const local = info.locals.filter(x => x.id === word && x.file === file && x.line > start && x.line <= line + 1).at(-1);
  if (local) return { ...local, kind: 'variable', code: `${local.id}: ${local.type}` };
  const see = new Set([file, ...(info.uses[file] ?? [])]);
  return info.names.find(x => x.id === word && (!x.file || see.has(x.file))) ?? null;
}
const before = (doc, pos) => /([A-Za-z_]\w*)((?:\[[^\]]*\])*)((?:\.\w+(?:\[[^\]]*\])*)*)\.\w*$/.exec(doc.lineAt(pos.line).text.slice(0, pos.character));
function fields(doc, pos) { // what can come after the point in "board.castle"
  const m = before(doc, pos), info = known.get(doc.uri.toString()); if (!m || !info) return null;
  let s = meaning(doc, pos.line, m[1])?.struct;
  for (const f of m[3].replace(/\[[^\]]*\]/g, '').split('.').filter(Boolean)) s = info.structs[s]?.find(x => x.id === f)?.struct;
  return info.structs[s] ?? [];
}
const box = (code, about) => { const m = new vscode.MarkdownString(); m.appendCodeblock(code, 'drift'); if (about) m.appendMarkdown(about.replace(/[\\`*_{}[\]()#+\-.!<>|]/g, '\\$&').replace(/\n/g, '  \n')); return m; };

exports.look = look; // for the tests
exports.activate = ctx => {
  marks = vscode.languages.createDiagnosticCollection('drift');
  const on = { language: 'drift' }, K = vscode.CompletionItemKind, KIND = { function: K.Function, type: K.Struct, constant: K.Constant, variable: K.Variable };
  ctx.subscriptions.push(marks,
    vscode.workspace.onDidOpenTextDocument(d => look(d)),
    vscode.workspace.onDidChangeTextDocument(e => isDrift(e.document) && soon(e.document)),
    vscode.workspace.onDidSaveTextDocument(() => { for (const d of vscode.workspace.textDocuments) if (isDrift(d)) soon(d); }), // it may be a library of another open file
    vscode.workspace.onDidCloseTextDocument(d => { const k = d.uri.toString(); for (const f of shown.get(k) ?? []) marks.delete(vscode.Uri.parse(f)); for (const m of [known, latest, shown]) m.delete(k); clearTimeout(timers.get(k)); }),
    vscode.languages.registerHoverProvider(on, { provideHover(doc, pos) {
      const r = doc.getWordRangeAtPosition(pos, /[A-Za-z_]\w*/); if (!r) return null;
      const text = doc.lineAt(pos.line).text, w = doc.getText(r), ahead = text.slice(0, r.start.character); if (/^[^"#]*#/.test(ahead)) return null;
      if (ahead.endsWith('.')) { const f = fields(doc, r.end)?.find(x => x.id === w); return f ? new vscode.Hover(box(`${f.id}: ${f.type}`), r) : null; }
      const m = meaning(doc, pos.line, w);
      if (m && m.file && m.file !== 'Drift') return new vscode.Hover(box(m.code || w, [m.about, m.file === path.basename(doc.uri.fsPath) ? '' : `From ${m.file}`].filter(Boolean).join('\n')), r);
      return WORDS[w] ? new vscode.Hover(box(...WORDS[w]), r) : null;
    } }),
    vscode.languages.registerDefinitionProvider(on, { provideDefinition(doc, pos) {
      const r = doc.getWordRangeAtPosition(pos, /[A-Za-z_]\w*/), m = r && meaning(doc, pos.line, doc.getText(r)); if (!m?.line) return null;
      const here = path.basename(doc.uri.fsPath), uri = m.file === here ? doc.uri : vscode.Uri.file(path.join(path.dirname(doc.uri.fsPath), m.file));
      return m.file === here || fs.existsSync(uri.fsPath) ? new vscode.Location(uri, new vscode.Position(m.line - 1, 0)) : null;
    } }),
    vscode.languages.registerCompletionItemProvider(on, { provideCompletionItems(doc, pos) {
      const line = doc.lineAt(pos.line).text.slice(0, pos.character); if (/^[^"#]*#/.test(line)) return [];
      const item = (id, kind, detail, about) => { const c = new vscode.CompletionItem(id, kind); c.detail = detail; if (about) c.documentation = about; return c; };
      const f = fields(doc, pos); if (f) return f.map(x => item(x.id, K.Field, x.type));
      const info = known.get(doc.uri.toString()), file = path.basename(doc.uri.fsPath), out = new Map();
      for (const w of KEYWORDS) out.set(w, item(w, K.Keyword, WORDS[w]?.[0], WORDS[w]?.[1]));
      for (const w in WORDS) if (!out.has(w)) out.set(w, item(w, K.Function, ...WORDS[w]));
      if (info) {
        const see = new Set([file, ...(info.uses[file] ?? [])]);
        for (const n of info.names) if (!n.file || see.has(n.file)) out.set(n.id, item(n.id, KIND[n.kind], n.code, n.about));
        for (const l of info.locals) if (l.file === file && l.line <= pos.line + 1 && meaning(doc, pos.line, l.id)?.line === l.line) out.set(l.id, item(l.id, K.Variable, l.type));
      }
      return [...out.values()];
    } }, '.'),
    vscode.languages.registerCodeActionsProvider(on, { provideCodeActions(doc, range, c) { // "Did you mean" in one click
      return c.diagnostics.filter(d => d.source === 'drift' && /^use /.test(d.code ?? '')).map(d => {
        const a = new vscode.CodeAction(`Change to "${d.code.slice(4)}"`, vscode.CodeActionKind.QuickFix); a.edit = new vscode.WorkspaceEdit(); a.edit.replace(doc.uri, d.range, d.code.slice(4)); a.diagnostics = [d]; a.isPreferred = true; return a;
      });
    } }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));
  return Promise.all(vscode.workspace.textDocuments.map(look));
};
exports.deactivate = () => worker?.terminate();
