export interface EdgeWhitespace {
  leading: string;
  trailing: string;
  core: string;
}

export function splitEdgeWhitespace(text: string): EdgeWhitespace {
  const leading = /^\s*/.exec(text)?.[0] ?? "";
  const rest = text.slice(leading.length);
  const trailing = /\s*$/.exec(rest)?.[0] ?? "";
  return {
    leading,
    trailing,
    core: rest.slice(0, rest.length - trailing.length),
  };
}
