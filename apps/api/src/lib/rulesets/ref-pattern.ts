const SPECIAL_TARGETS = ['~DEFAULT_BRANCH', '~ALL'] as const;

export function normalizeRefPattern(target: 'branch' | 'tag', pattern: string) {
  if (SPECIAL_TARGETS.includes(pattern as (typeof SPECIAL_TARGETS)[number]))
    return pattern;
  if (!pattern.startsWith('refs/'))
    return `refs/${target === 'branch' ? 'heads' : 'tags'}/${pattern}`;
  return pattern;
}

export function refTargeted(
  payload: {
    target: 'branch' | 'tag';
    include: string[];
    exclude: string[];
  },
  ref: string,
  defaultBranch: string,
) {
  const prefix = payload.target === 'branch' ? 'refs/heads/' : 'refs/tags/';
  // anything outside the target's namespace (refs/pull/*, the other type) is never targeted
  if (!ref.startsWith(prefix)) return false;

  const [included, excluded] = [payload.include, payload.exclude].map(
    (patterns) =>
      patterns.some((pattern) => {
        const full = normalizeRefPattern(payload.target, pattern);
        if (full === '~ALL') return true;
        if (full === '~DEFAULT_BRANCH')
          return ref === `refs/heads/${defaultBranch}`;
        return fnmatch(full, ref);
      }),
  );
  return included && !excluded;
}

type Token = '**/' | '*' | ((char: string) => boolean);

// GitHub's fnmatch, which is Ruby's `File.fnmatch` with `FNM_PATHNAME`: `*`, `?` and `[...]` never cross `/`, only `**/` does, a trailing `**` is a plain `*`, and braces are literal. Walks the set of ref positions each token can reach rather than backtracking, so any pattern costs at most tokens × ref length. Both strings are walked by code point, as Ruby walks UTF-8 characters.
function fnmatch(pattern: string, ref: string) {
  const chars = Array.from(ref);
  let reached = Array.from({ length: chars.length + 1 }, (_, at) => at === 0);
  for (const token of tokensOf(Array.from(pattern))) {
    const next = reached.map(() => false);
    let open = false;
    for (let at = 0; at <= chars.length; at++) {
      if (token === '**/') {
        // Nothing, or anything up to and including a `/`.
        next[at] = reached[at] || (open && chars[at - 1] === '/');
        open ||= reached[at];
      } else if (token === '*') {
        open = reached[at] || (open && chars[at - 1] !== '/');
        next[at] = open;
      } else if (reached[at] && at < chars.length && token(chars[at]!)) {
        next[at + 1] = true;
      }
    }
    reached = next;
  }
  return reached[chars.length];
}

function tokensOf(pattern: string[]) {
  const tokens: Token[] = [];
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at];
    if (char === '*' && pattern[at + 1] === '*' && pattern[at + 2] === '/') {
      tokens.push('**/');
      at += 2;
    } else if (char === '*') {
      tokens.push('*');
      while (pattern[at + 1] === '*') at++;
    } else if (char === '?') {
      tokens.push((c) => c !== '/');
    } else if (char === '\\') {
      // A trailing `\` escapes nothing and matches nothing, as in Ruby.
      const escaped = pattern[++at];
      if (escaped !== undefined) tokens.push((c) => c === escaped);
    } else if (char === '[') {
      const bracket = bracketAt(pattern, at);
      // A class that never closes fails wherever it is tried, so the pattern matches nothing.
      if (!bracket) return [() => false];
      tokens.push(bracket.matches);
      at = bracket.end;
    } else {
      tokens.push((c) => c === char);
    }
  }
  return tokens;
}

/** Ruby's `bracket` in dir.c: the class opened at `open` and the index of its closing `]`, or undefined when it never closes. A `]` straight after `[` or `[!` closes an empty class; `\` takes the next character literally; `-` before `]` is a member. */
function bracketAt(pattern: string[], open: number) {
  let at = open + 1;
  const negated = pattern[at] === '!' || pattern[at] === '^';
  if (negated) at++;
  const member = () => {
    if (pattern[at] === '\\') at++;
    return pattern[at++]?.codePointAt(0);
  };
  const ranges: [number, number][] = [];
  while (pattern[at] !== ']') {
    const low = member();
    if (low === undefined) return undefined;
    let high = low;
    if (pattern[at] === '-' && pattern[at + 1] !== ']') {
      at++;
      const end = member();
      if (end === undefined) return undefined;
      high = end;
    }
    ranges.push([low, high]);
  }
  return {
    end: at,
    // A backwards range such as `z-a` matches only its two ends, as Ruby's fnmatch has it.
    matches: (c: string) => {
      const point = c.codePointAt(0)!;
      return (
        c !== '/' &&
        ranges.some(
          ([low, high]) =>
            point === low || point === high || (low <= point && point <= high),
        ) !== negated
      );
    },
  };
}
