import {declarations, prepare} from "./engine.js";

// Preserve offsets for the gutter and code highlights, including inline comments.
function masked(text) {
  return text.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    token => token.startsWith('"') ? '"'+ ' '.repeat(token.length-2)+'"' : token.replace(/[^\n]/g, " "));
}

function conditions(source) {
  const clean = masked(source);
  const items = [];
  let depth = 0, pos = clean.indexOf(":-") + 2;
  for (let i=pos; i<clean.length; i++) {
    const ch = clean[i];
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) depth--;
    if (ch === ";") return [];
    if (!depth && (ch === "," || i === clean.length-1)) {
      const part = clean.slice(pos, i);
      const start = pos + part.length - part.trimStart().length;
      const end = pos + part.trimEnd().length;
      if (end > start) items.push({start, end, text: source.slice(start,end)});
      pos = i + 1;
    }
  }
  return items;
}

export function scanRules(source) {
  const clean = masked(source);
  const rules = [];
  const pattern = /^[ \t]*(\w+)\s*\([^()]*?\)\s*:-/gm;
  for (const match of clean.matchAll(pattern)) {
    const end = clean.slice(match.index+match[0].length).search(/\.(?=\s|$)/);
    if (end < 0) continue;
    const rule = source.slice(match.index,match.index+match[0].length+end+1);
    rules.push({source:rule, name:match[1], line:source.slice(0,match.index).split("\n").length,
      elements:conditions(rule)});
  }
  return rules;
}

// Evaluate all rule prefixes together in one isolated interpreter instance.
export function traceProgram(data, context, rule, stdlib) {
  const steps = conditions(rule);
  if (!steps.length) throw Error("Choose a conjunctive rule without alternatives to step through.");
  if (steps.length > 32) throw Error("Choose a rule with at most 32 conditions.");
  const schema = declarations(prepare(data,context,stdlib).program);
  const vars = new Map(), body = [];
  let program = context.replace(/^[ \t]*\.output\b.*$/gm,"");
  for (const [i, step] of steps.entries()) {
    const atom = step.text.match(/^(\w+)\s*\(([\s\S]*)\)$/);
    const signature = atom && schema.get(atom[1]);
    step.kind = signature ? "atom" : step.text.startsWith("!") ? "neg" : "constraint";
    if (signature) {
      masked(atom[2]).split(",").forEach((term, j) => {
        const name = term.trim();
        if (name !== "_" && /^[a-zA-Z_]\w*$/.test(name) && signature.args[j] && !vars.has(name))
          vars.set(name,signature.args[j][1]);
      });
    }
    step.vars = [...vars.keys()];
    step.types = [...vars.values()];
    body.push(step.text);
    const rel = "play_step_" + i;
    const fields = step.types.map((type,j) => "v"+j+":"+type).join(", ");
    program += "\n.decl "+rel+"("+(fields || "one:number")+")\n.output "+rel+"\n";
    program += rel+"("+(step.vars.join(", ") || "1")+") :- "+body.join(",\n")+".\n";
  }
  return {program,steps};
}
