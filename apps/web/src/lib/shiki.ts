import {
  codeToTokens,
  bundledLanguages,
  type ThemedToken,
} from 'shiki';
import type { Theme } from './theme';

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  typescript: 'typescript',
  ts: 'typescript',
  tsx: 'tsx',
  javascript: 'javascript',
  js: 'javascript',
  jsx: 'jsx',
  python: 'python',
  py: 'python',
  go: 'go',
  rust: 'rust',
  rs: 'rust',
  java: 'java',
  kotlin: 'kotlin',
  ruby: 'ruby',
  php: 'php',
  c: 'c',
  cpp: 'cpp',
  csharp: 'csharp',
  cs: 'csharp',
  swift: 'swift',
  scala: 'scala',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  sql: 'sql',
  markdown: 'markdown',
  md: 'markdown',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  html: 'html',
  css: 'css',
  scss: 'scss',
  graphql: 'graphql',
  prisma: 'prisma',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
};

export function resolveShikiLanguage(language: string): string {
  const normalized = language.trim().toLowerCase();
  const mapped = LANGUAGE_ALIASES[normalized] ?? normalized;
  if (mapped in bundledLanguages) {
    return mapped;
  }
  return 'text';
}

export async function tokenizeCodeLines(
  code: string,
  language: string,
  theme: Theme,
): Promise<ThemedToken[][]> {
  const shikiLang = resolveShikiLanguage(language);
  const shikiTheme = theme === 'dark' ? 'github-dark' : 'github-light';

  const result = await codeToTokens(code, {
    lang: shikiLang as Parameters<typeof codeToTokens>[1]['lang'],
    theme: shikiTheme,
  });

  return result.tokens;
}
