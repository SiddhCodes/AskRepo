declare module 'tree-sitter-typescript' {
  import type Parser from 'tree-sitter';
  const language: {
    typescript: Parser.Language;
    tsx: Parser.Language;
  };
  export = language;
}

declare module 'tree-sitter-javascript' {
  import type Parser from 'tree-sitter';
  const language: Parser.Language;
  export = language;
}

declare module 'tree-sitter-python' {
  import type Parser from 'tree-sitter';
  const language: Parser.Language;
  export = language;
}
