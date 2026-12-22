import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUp,
  Code2,
  Database,
  FileCode2,
  GitBranch,
  Layers,
  Menu,
  MessageSquare,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { ThemeToggle } from '../components/ThemeToggle';
import { AskRepoLogo } from '../components/icons/AskRepoLogo';
import '../styles/landing.css';

type StageId = 'clone' | 'parse' | 'embed' | 'cite';

const STAGE_PILLS: ReadonlyArray<{
  id: StageId;
  label: string;
  xPercent: number;
  waveDelay: string;
}> = [
  {
    id: 'clone',
    label: 'Clone',
    xPercent: (170 / 1092) * 100,
    waveDelay: '0s',
  },
  {
    id: 'parse',
    label: 'Parse',
    xPercent: (333 / 1092) * 100,
    waveDelay: '0.9s',
  },
  {
    id: 'embed',
    label: 'Embed',
    xPercent: (756 / 1092) * 100,
    waveDelay: '1.8s',
  },
  {
    id: 'cite',
    label: 'Cite',
    xPercent: (922 / 1092) * 100,
    waveDelay: '2.7s',
  },
];

const DEFAULT_STAGE = STAGE_PILLS[0]!;
const LINE_Y_PERCENT = (11 / 280) * 100;

const PIPELINE_STAGES = [
  {
    id: 'clone' as StageId,
    step: '01',
    status: 'CLONING',
    title: 'Shallow Clone & File Filtering',
    description:
      'Clones the target GitHub branch at depth 1 and skips binaries, lockfiles, build outputs, and oversized files before parsing.',
    detail: 'git.service.ts · file-filter.ts',
    icon: GitBranch,
  },
  {
    id: 'parse' as StageId,
    step: '02',
    status: 'PARSING',
    title: 'Tree-sitter AST Chunking',
    description:
      'Parses TypeScript, TSX, JavaScript, JSX, and Python into symbol-named functions, classes, and blocks, with line-window fallback.',
    detail: 'ast-chunker.ts · 100 lines max',
    icon: Code2,
  },
  {
    id: 'embed' as StageId,
    step: '03',
    status: 'EMBEDDING',
    title: 'Dense + Sparse Vector Upsert',
    description:
      'Generates gemini-embedding-001 dense embeddings alongside sparse keyword tokens and indexes them into commit-SHA Pinecone namespaces.',
    detail: 'embedding.service.ts · Pinecone',
    icon: Database,
  },
  {
    id: 'cite' as StageId,
    step: '04',
    status: 'READY',
    title: 'Live SSE Progress & Citations',
    description:
      'Streams QUEUED through READY updates over SSE, supports upstream commit sync, and serves grounded answers with line citations.',
    detail: 'IngestionStepper · citations.ts',
    icon: Sparkles,
  },
] as const;

type DiffKind = 'context' | 'remove' | 'add';

interface PreviewLine {
  num: number;
  text: string;
  kind: DiffKind;
}

interface PreviewFile {
  path: string;
  highlightStart: number;
  highlightEnd: number;
  removedCount: number;
  addedCount: number;
  lines: ReadonlyArray<PreviewLine>;
}

const DEFAULT_PREVIEW_FILE: PreviewFile = {
  path: 'apps/api/src/services/retrieval.ts',
  highlightStart: 27,
  highlightEnd: 33,
  removedCount: 2,
  addedCount: 4,
  lines: [
    { num: 15, kind: 'context', text: 'const DEFAULT_RRF_K = 60;' },
    { num: 16, kind: 'context', text: 'const DEFAULT_TOP_K = 8;' },
    { num: 22, kind: 'context', text: 'export function mergeWithRrf(' },
    {
      num: 23,
      kind: 'context',
      text: '  vectorResults: readonly RetrievedCodeChunk[],',
    },
    {
      num: 24,
      kind: 'context',
      text: '  keywordResults: readonly RetrievedCodeChunk[],',
    },
    {
      num: 25,
      kind: 'remove',
      text: '  // Old: dense-only sort missed exact symbol matches',
    },
    {
      num: 26,
      kind: 'remove',
      text: '  return vectorResults.slice(0, DEFAULT_TOP_K);',
    },
    {
      num: 27,
      kind: 'add',
      text: '  // Fixed: Reciprocal Rank Fusion over dense + sparse',
    },
    {
      num: 28,
      kind: 'add',
      text: '  const score = 1 / (k + rank);',
    },
    {
      num: 29,
      kind: 'add',
      text: '  return [...fused.values()]',
    },
    {
      num: 30,
      kind: 'add',
      text: '    .sort((a, b) => b.rrfScore - a.rrfScore).slice(0, topN);',
    },
    { num: 33, kind: 'context', text: '}' },
  ],
};

const PREVIEW_FILES: Readonly<Record<string, PreviewFile>> = {
  'apps/api/src/services/retrieval.ts': DEFAULT_PREVIEW_FILE,
  'apps/api/src/services/qa.service.ts': {
    path: 'apps/api/src/services/qa.service.ts',
    highlightStart: 20,
    highlightEnd: 27,
    removedCount: 2,
    addedCount: 4,
    lines: [
      {
        num: 16,
        kind: 'context',
        text: 'const retrieved = await retrieveRelevantChunks({ repoId, query });',
      },
      {
        num: 18,
        kind: 'remove',
        text: '// Old: single-shot snippet answer without full file check',
      },
      {
        num: 19,
        kind: 'remove',
        text: 'return streamAnswerFromSnippets(retrieved);',
      },
      {
        num: 20,
        kind: 'add',
        text: '// Fixed: Gemini invokes readFile & listFiles before citing',
      },
      {
        num: 21,
        kind: 'add',
        text: 'if (toolCall.name === "readFile") return executeReadFileTool(repoId, args);',
      },
      {
        num: 23,
        kind: 'add',
        text: 'if (toolCall.name === "listFiles") return executeListFilesTool(repoId, args);',
      },
      {
        num: 26,
        kind: 'add',
        text: 'const citations = parseCitations(fullMarkdown);',
      },
      {
        num: 27,
        kind: 'context',
        text: 'emit({ type: "done", content, citations });',
      },
    ],
  },
  'apps/worker/src/services/ast-chunker.ts': {
    path: 'apps/worker/src/services/ast-chunker.ts',
    highlightStart: 46,
    highlightEnd: 51,
    removedCount: 2,
    addedCount: 3,
    lines: [
      { num: 42, kind: 'context', text: 'const LANGUAGE_GRAMMARS = {' },
      {
        num: 43,
        kind: 'context',
        text: '  typescript: TypeScriptGrammars.typescript, tsx: TypeScriptGrammars.tsx,',
      },
      {
        num: 44,
        kind: 'context',
        text: '  javascript: JavaScriptGrammar, jsx: JavaScriptGrammar, python: PythonGrammar,',
      },
      { num: 45, kind: 'context', text: '};' },
      {
        num: 46,
        kind: 'remove',
        text: '// Old: naive fixed-line split severed function bodies',
      },
      {
        num: 47,
        kind: 'remove',
        text: 'return splitByLines({ content, maxLines: 100 });',
      },
      {
        num: 48,
        kind: 'add',
        text: '// Fixed: Tree-sitter AST nodes + 10-line overlap on oversized blocks',
      },
      {
        num: 49,
        kind: 'add',
        text: 'const astChunks = extractTopLevelAstNodes(parser.parse(content));',
      },
      {
        num: 51,
        kind: 'add',
        text: 'return mergeSmallAdjacentChunks(astChunks);',
      },
    ],
  },
};

export function LandingPage() {
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeStageId, setActiveStageId] = useState<StageId>('clone');
  const [heroQuestion, setHeroQuestion] = useState('');
  const [activeFile, setActiveFile] = useState<string>(
    'apps/api/src/services/retrieval.ts',
  );
  const [activeRange, setActiveRange] = useState<{
    start: number;
    end: number;
  }>({ start: 27, end: 33 });

  const selectPreviewCitation = (
    filePath: string,
    start: number,
    end: number,
  ) => {
    setActiveFile(filePath);
    setActiveRange({ start, end });
  };

  const handleHeroChatSubmit = (event: FormEvent) => {
    event.preventDefault();
    void navigate('/login?mode=register');
  };

  const currentPreviewFile: PreviewFile =
    PREVIEW_FILES[activeFile] ?? DEFAULT_PREVIEW_FILE;

  const currentStage =
    STAGE_PILLS.find((stage) => stage.id === activeStageId) ?? DEFAULT_STAGE;

  return (
    <div className="landing-root relative min-h-screen w-full">
      <div
        aria-hidden="true"
        className="landing-hero-backdrop pointer-events-none absolute inset-x-0 top-0 h-[100dvh]"
      />

      {/* Top 1px accent rule */}
      <div
        aria-hidden="true"
        className="relative z-10 h-px w-full bg-[var(--blue-500)] opacity-85"
      />

      {/* Clean Navbar */}
      <header className="relative z-20 mx-auto mt-[8px] w-full max-w-[1092px] px-[12px] min-[600px]:px-[33px]">
        <nav
          aria-label="Primary"
          className="flex h-[51px] items-center justify-between gap-2 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] pl-[12px] pr-[7px] min-[600px]:pl-[15px]"
        >
          {/* Logo */}
          <Link
            to="/"
            className="landing-focus inline-flex shrink-0 items-center gap-[8px] rounded-[4px] text-[var(--gray-1000)] no-underline"
          >
            <AskRepoLogo className="h-7 w-7 shrink-0" />
            <span
              className="text-[14px] font-semibold leading-[18px] tracking-tight"
              style={{ fontFamily: 'var(--lp-font-display)' }}
            >
              AskRepo
            </span>
          </Link>

          {/* Clean section links (>= 900px) */}
          <ul className="m-0 hidden list-none items-center gap-[28px] p-0 min-[900px]:flex">
            <li>
              <a
                href="#pipeline"
                className="landing-focus rounded-[2px] text-[12px] font-normal text-[var(--gray-900)] transition-colors duration-150 hover:text-[var(--gray-1000)]"
              >
                Pipeline
              </a>
            </li>
            <li>
              <a
                href="#retrieval"
                className="landing-focus rounded-[2px] text-[12px] font-normal text-[var(--gray-900)] transition-colors duration-150 hover:text-[var(--gray-1000)]"
              >
                Retrieval
              </a>
            </li>
            <li>
              <a
                href="#workspace-preview"
                className="landing-focus rounded-[2px] text-[12px] font-normal text-[var(--gray-900)] transition-colors duration-150 hover:text-[var(--gray-1000)]"
              >
                Workspace
              </a>
            </li>
            <li>
              <a
                href="#architecture"
                className="landing-focus rounded-[2px] text-[12px] font-normal text-[var(--gray-900)] transition-colors duration-150 hover:text-[var(--gray-1000)]"
              >
                Architecture
              </a>
            </li>
          </ul>

          {/* Right actions */}
          <div className="flex shrink-0 items-center gap-[8px]">
            <div className="hidden min-[420px]:inline-flex">
              <ThemeToggle />
            </div>

            <Link
              to="/login"
              className="landing-btn landing-btn-outline hidden min-[600px]:inline-flex"
            >
              Sign in
            </Link>

            <Link
              to="/login?mode=register"
              className="landing-btn landing-btn-primary !px-3 text-[11px] min-[420px]:!px-[14px] min-[420px]:text-[12px]"
            >
              Get started
            </Link>

            <button
              type="button"
              aria-label="Toggle navigation menu"
              aria-expanded={mobileMenuOpen}
              aria-controls="landing-mobile-menu"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="landing-btn landing-btn-outline min-[900px]:hidden !px-2.5"
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Menu className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </nav>

        {/* Mobile menu (< 900px) */}
        {mobileMenuOpen && (
          <div
            id="landing-mobile-menu"
            className="mt-2 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-3 shadow-lg min-[900px]:hidden"
          >
            <div className="flex flex-col gap-1.5 text-[12px]">
              <a
                href="#pipeline"
                onClick={() => setMobileMenuOpen(false)}
                className="landing-focus rounded-[5px] px-2.5 py-1.5 text-[var(--gray-1000)] hover:bg-[var(--gray-100)]"
              >
                Pipeline
              </a>
              <a
                href="#retrieval"
                onClick={() => setMobileMenuOpen(false)}
                className="landing-focus rounded-[5px] px-2.5 py-1.5 text-[var(--gray-1000)] hover:bg-[var(--gray-100)]"
              >
                Retrieval
              </a>
              <a
                href="#workspace-preview"
                onClick={() => setMobileMenuOpen(false)}
                className="landing-focus rounded-[5px] px-2.5 py-1.5 text-[var(--gray-1000)] hover:bg-[var(--gray-100)]"
              >
                Workspace
              </a>
              <a
                href="#architecture"
                onClick={() => setMobileMenuOpen(false)}
                className="landing-focus rounded-[5px] px-2.5 py-1.5 text-[var(--gray-1000)] hover:bg-[var(--gray-100)]"
              >
                Architecture
              </a>
              <div className="mt-1 flex items-center gap-2 border-t border-[var(--gray-200)] pt-2 min-[600px]:hidden">
                <Link
                  to="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="landing-btn landing-btn-outline flex-1"
                >
                  Sign in
                </Link>
                <div className="min-[420px]:hidden">
                  <ThemeToggle />
                </div>
              </div>
            </div>
          </div>
        )}
      </header>

      <main className="w-full">
        {/* Full-screen 100dvh Hero */}
        <div className="relative z-10 flex min-h-[calc(100dvh-60px)] flex-col justify-evenly pb-6 pt-3 sm:pb-8 sm:pt-4">
          <section
            aria-labelledby="landing-hero-heading"
            className="mx-auto w-full max-w-[1092px] px-4 text-center"
          >
            <div className="mx-auto inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 py-1 text-[10px] text-[var(--gray-900)] shadow-xs sm:text-[11px]">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--blue-500)]"
              />
              <span className="truncate">
                AI Codebase Q&amp;A · Tree-sitter AST · Hybrid RRF
              </span>
            </div>

            <h1 id="landing-hero-heading" className="landing-display mt-4">
              Ask any repository.
              <br />
              Get line-cited{' '}
              <span className="landing-headline-accent">AI answers.</span>
            </h1>

            <p className="landing-mono mx-auto mt-[14px] max-w-[440px] text-[12px] font-normal leading-[20px] text-[var(--gray-900)] sm:text-[13px] sm:leading-[21px]">
              Index public GitHub repositories with Tree-sitter AST chunking,
              Pinecone hybrid search, and Gemini tool-calling.
            </p>

            <div className="mt-[20px] flex flex-wrap items-center justify-center gap-[12px]">
              <Link
                to="/login?mode=register"
                className="landing-btn landing-btn-primary"
              >
                Start indexing
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              <Link to="/login" className="landing-btn landing-btn-outline">
                Sign in
              </Link>
            </div>
          </section>

          {/* Flow graphic, animated stage pills & clean chat bar */}
          <section
            aria-label="Indexing pipeline stages"
            className="relative mt-4 w-full overflow-x-clip pt-5 sm:mt-5"
          >
            {/* Mobile (< 600px): 2x2 stage grid + short stem into chat */}
            <div className="px-4 min-[600px]:hidden">
              <ul className="mx-auto grid max-w-[280px] list-none grid-cols-2 gap-2.5 p-0">
                {STAGE_PILLS.map((pill) => {
                  const active = pill.id === currentStage.id;
                  return (
                    <li key={pill.id} className="flex justify-center">
                      <button
                        type="button"
                        data-active={active}
                        onClick={() => setActiveStageId(pill.id)}
                        style={{ animationDelay: pill.waveDelay }}
                        className="landing-pill lp-pill-wave w-full"
                      >
                        {pill.label}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div
                aria-hidden="true"
                className="mx-auto flex flex-col items-center pt-2"
              >
                <div className="h-6 w-px bg-gradient-to-b from-[var(--gray-200)] to-[var(--blue-500)]" />
              </div>
            </div>

            {/* Desktop / Tablet (>= 600px): symmetrical converging-lines SVG */}
            <div className="relative mx-auto hidden w-full max-w-[1092px] min-[600px]:block">
              {/* Full-bleed horizontal line aligned to SVG y=11 */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 h-px w-screen -translate-x-1/2 bg-[var(--gray-200)]"
                style={{ top: `${LINE_Y_PERCENT}%` }}
              />

              <svg
                viewBox="0 0 1092 280"
                width="100%"
                fill="none"
                aria-hidden="true"
                className="block h-auto w-full"
              >
                <defs>
                  <g id="lp-half-curves">
                    <path d="M201 11C370 28 520 90 546 202" />
                    <path d="M370 11C465 30 546 100 546 185" />
                    <path d="M481 11C530 38 546 80 546 175" />
                  </g>

                  <linearGradient
                    id="lp-curve-fade"
                    x1="0"
                    y1="11"
                    x2="0"
                    y2="205"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop
                      offset="0%"
                      stopColor="var(--blue-500)"
                      stopOpacity="0.24"
                    />
                    <stop
                      offset="48%"
                      stopColor="var(--blue-500)"
                      stopOpacity="0.68"
                    />
                    <stop
                      offset="100%"
                      stopColor="var(--blue-500)"
                      stopOpacity="1"
                    />
                  </linearGradient>

                  <linearGradient
                    id="lp-stem-fade"
                    x1="546"
                    y1="170"
                    x2="546"
                    y2="278"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop
                      offset="0%"
                      stopColor="var(--blue-500)"
                      stopOpacity="1"
                    />
                    <stop
                      offset="85%"
                      stopColor="var(--blue-500)"
                      stopOpacity="0.85"
                    />
                    <stop
                      offset="100%"
                      stopColor="var(--blue-500)"
                      stopOpacity="0.95"
                    />
                  </linearGradient>

                  <filter
                    id="lp-curve-glow"
                    x="-60"
                    y="-40"
                    width="1212"
                    height="360"
                    filterUnits="userSpaceOnUse"
                  >
                    <feGaussianBlur stdDeviation="8" />
                  </filter>

                  <filter
                    id="lp-dot-glow"
                    x="516"
                    y="150"
                    width="60"
                    height="150"
                    filterUnits="userSpaceOnUse"
                  >
                    <feGaussianBlur stdDeviation="3.5" />
                  </filter>
                </defs>

                <path
                  d="M0 11H1092"
                  stroke="var(--gray-200)"
                  vectorEffect="non-scaling-stroke"
                />

                {/* Curve glow (left + mirrored right) */}
                <use
                  href="#lp-half-curves"
                  transform="translate(-2 3)"
                  stroke="var(--blue-500)"
                  strokeWidth="14"
                  strokeLinecap="round"
                  opacity="0.16"
                  filter="url(#lp-curve-glow)"
                />
                <g transform="translate(1092 0) scale(-1 1)">
                  <use
                    href="#lp-half-curves"
                    transform="translate(-2 3)"
                    stroke="var(--blue-500)"
                    strokeWidth="14"
                    strokeLinecap="round"
                    opacity="0.16"
                    filter="url(#lp-curve-glow)"
                  />
                </g>

                {/* Sharp converging curves (left + mirrored right) */}
                <use
                  href="#lp-half-curves"
                  stroke="url(#lp-curve-fade)"
                  strokeWidth="1.25"
                  vectorEffect="non-scaling-stroke"
                />
                <use
                  href="#lp-half-curves"
                  transform="translate(1092 0) scale(-1 1)"
                  stroke="url(#lp-curve-fade)"
                  strokeWidth="1.25"
                  vectorEffect="non-scaling-stroke"
                />

                {/* Synchronized orbs launched from Clone -> Parse -> Embed -> Cite */}
                <circle
                  r="2.8"
                  fill="var(--blue-500)"
                  className="lp-motion-orb"
                  opacity="0.95"
                >
                  <animateMotion
                    dur="3.6s"
                    begin="0s"
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;1"
                    keySplines="0.4 0 0.2 1"
                    path="M201 11C370 28 520 90 546 202V276"
                  />
                </circle>
                <circle
                  r="2.6"
                  fill="var(--blue-500)"
                  className="lp-motion-orb"
                  opacity="0.9"
                >
                  <animateMotion
                    dur="3.6s"
                    begin="0.9s"
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;1"
                    keySplines="0.4 0 0.2 1"
                    path="M370 11C465 30 546 100 546 185V276"
                  />
                </circle>
                <circle
                  r="2.6"
                  fill="var(--blue-500)"
                  className="lp-motion-orb"
                  opacity="0.9"
                >
                  <animateMotion
                    dur="3.6s"
                    begin="1.8s"
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;1"
                    keySplines="0.4 0 0.2 1"
                    path="M722 11C627 30 546 100 546 185V276"
                  />
                </circle>
                <circle
                  r="2.8"
                  fill="var(--blue-500)"
                  className="lp-motion-orb"
                  opacity="0.95"
                >
                  <animateMotion
                    dur="3.6s"
                    begin="2.7s"
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;1"
                    keySplines="0.4 0 0.2 1"
                    path="M891 11C722 28 572 90 546 202V276"
                  />
                </circle>
                <circle
                  r="2"
                  fill="var(--blue-500)"
                  className="lp-motion-orb"
                  opacity="0.7"
                >
                  <animateMotion
                    dur="3.6s"
                    begin="0.45s"
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;1"
                    keySplines="0.4 0 0.2 1"
                    path="M481 11C530 38 546 80 546 175V276"
                  />
                </circle>
                <circle
                  r="2"
                  fill="var(--blue-500)"
                  className="lp-motion-orb"
                  opacity="0.7"
                >
                  <animateMotion
                    dur="3.6s"
                    begin="2.25s"
                    repeatCount="indefinite"
                    calcMode="spline"
                    keyTimes="0;1"
                    keySplines="0.4 0 0.2 1"
                    path="M611 11C562 38 546 80 546 175V276"
                  />
                </circle>

                {/* Convergence halo */}
                <circle
                  cx="546"
                  cy="185"
                  r="14"
                  fill="var(--blue-500)"
                  opacity="0.14"
                  filter="url(#lp-curve-glow)"
                />

                {/* Vertical center stem meeting the chat port */}
                <path
                  d="M546 170V278"
                  stroke="url(#lp-stem-fade)"
                  strokeWidth="1.35"
                  vectorEffect="non-scaling-stroke"
                />

                {/* Calm pulsing beacon along lower stem */}
                <g className="lp-stem-beacon">
                  <circle
                    cx="546"
                    cy="248"
                    r="8"
                    fill="var(--blue-500)"
                    opacity="0.22"
                    filter="url(#lp-dot-glow)"
                  />
                  <circle cx="546" cy="248" r="3.5" fill="var(--blue-500)" />
                </g>
              </svg>

              {/* >= 600px: stage pills centered on the horizontal line */}
              <ul className="pointer-events-none m-0 list-none p-0">
                {STAGE_PILLS.map((pill) => {
                  const active = pill.id === currentStage.id;
                  return (
                    <li
                      key={pill.id}
                      className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2"
                      style={{
                        left: `${pill.xPercent}%`,
                        top: `${LINE_Y_PERCENT}%`,
                      }}
                    >
                      <button
                        type="button"
                        data-active={active}
                        onClick={() => setActiveStageId(pill.id)}
                        style={{ animationDelay: pill.waveDelay }}
                        className="landing-pill lp-pill-wave"
                      >
                        {pill.label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            {/* Clean AskRepo Chat Bar right where the stem drops */}
            <div className="relative z-10 mx-auto max-w-[520px] px-4">
              {/* Receiving drop port dot with subtle ripple */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 top-0 z-20 -translate-x-1/2 -translate-y-1/2"
              >
                <span className="lp-port-ripple absolute inset-0 rounded-full bg-[var(--blue-500)]" />
                <span className="relative block h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-100)] bg-[var(--blue-500)] shadow-[0_0_10px_var(--blue-500)]" />
              </div>

              <div className="rounded-[12px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-3.5 text-left shadow-sm sm:p-4">
                {/* Simple, clean chat preview */}
                <div className="flex justify-end">
                  <div className="rounded-[8px] bg-[var(--gray-1000)] px-3 py-1.5 text-[12px] text-[var(--bg-100)]">
                    How does AskRepo find and cite answers?
                  </div>
                </div>

                <div className="mt-3 flex items-start gap-2.5">
                  <AskRepoLogo className="mt-0.5 h-5 w-5 shrink-0" />
                  <div className="min-w-0 flex-1 text-[12px] leading-relaxed text-[var(--gray-900)]">
                    It matches AST-chunked code with hybrid search and cites the
                    exact source lines{' '}
                    <a
                      href="#workspace-preview"
                      onClick={() =>
                        selectPreviewCitation(
                          'apps/api/src/services/retrieval.ts',
                          27,
                          33,
                        )
                      }
                      className="landing-focus inline-block rounded bg-[var(--blue-500)]/10 px-1.5 py-0.5 text-[11px] font-medium text-[var(--blue-500)] hover:underline"
                    >
                      retrieval.ts:27-33
                    </a>
                  </div>
                </div>

                {/* Clean interactive chat input bar */}
                <form
                  onSubmit={handleHeroChatSubmit}
                  className="mt-3.5 flex items-center gap-2 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-200)] p-1.5 pl-3 focus-within:border-[var(--gray-1000)]"
                >
                  <input
                    type="text"
                    value={heroQuestion}
                    onChange={(e) => setHeroQuestion(e.target.value)}
                    placeholder="Ask a question about any GitHub repo..."
                    aria-label="Ask a question about any GitHub repository"
                    className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--gray-1000)] outline-none placeholder:text-[var(--gray-700)]"
                  />
                  <button
                    type="submit"
                    aria-label="Start chatting with a repository"
                    className="landing-focus inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] bg-[var(--gray-1000)] text-[var(--bg-100)] transition hover:opacity-85"
                  >
                    <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </form>
              </div>
            </div>
          </section>
        </div>

        {/* Detailed Section 1: 4-Stage Ingestion Pipeline */}
        <section
          id="pipeline"
          className="border-t border-[var(--gray-200)] bg-[var(--bg-100)] py-12 sm:py-20"
        >
          <div className="mx-auto max-w-[1092px] px-4 sm:px-[33px]">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
              <div className="max-w-2xl">
                <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--blue-500)]">
                  Ingestion Pipeline
                </p>
                <h2
                  className="mt-2 text-xl font-semibold tracking-tight text-[var(--gray-1000)] sm:text-[28px]"
                  style={{ fontFamily: 'var(--lp-font-display)' }}
                >
                  From any public GitHub URL to indexed code chunks.
                </h2>
                <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--gray-900)] sm:text-[13px]">
                  Background BullMQ workers process each repository through four
                  tracked stages and stream live status updates back to the
                  dashboard.
                </p>
              </div>
              <div className="text-[11px] text-[var(--gray-700)]">
                Click any stage to inspect
              </div>
            </div>

            <div className="mt-8 grid gap-4 sm:mt-10 sm:grid-cols-2 lg:grid-cols-4">
              {PIPELINE_STAGES.map((stage) => {
                const Icon = stage.icon;
                const isActive = stage.id === currentStage.id;
                return (
                  <button
                    key={stage.status}
                    type="button"
                    data-active={isActive}
                    onClick={() => setActiveStageId(stage.id)}
                    className="landing-stage-card landing-focus flex min-w-0 cursor-pointer flex-col justify-between rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-200)] p-4 text-left sm:p-5"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-[6px] border transition-colors ${
                            isActive
                              ? 'border-[var(--blue-500)] bg-[var(--blue-500)]/10 text-[var(--blue-500)]'
                              : 'border-[var(--gray-200)] bg-[var(--bg-100)] text-[var(--gray-1000)]'
                          }`}
                        >
                          <Icon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-medium tracking-wider ${
                            isActive
                              ? 'border-[var(--blue-500)] bg-[var(--bg-100)] text-[var(--blue-500)]'
                              : 'border-[var(--gray-200)] bg-[var(--bg-100)] text-[var(--gray-900)]'
                          }`}
                        >
                          {stage.status}
                        </span>
                      </div>

                      <h3 className="mt-4 text-[14px] font-semibold text-[var(--gray-1000)]">
                        {stage.title}
                      </h3>
                      <p className="mt-2 text-[12px] leading-relaxed text-[var(--gray-900)]">
                        {stage.description}
                      </p>
                    </div>

                    <div className="mt-4 w-full truncate border-t border-[var(--gray-200)] pt-3 text-[11px] text-[var(--gray-700)]">
                      {stage.detail}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Detailed Section 2: Hybrid Retrieval & Grounded Q&A */}
        <section
          id="retrieval"
          className="border-t border-[var(--gray-200)] bg-[var(--bg-200)] py-12 sm:py-20"
        >
          <div className="mx-auto max-w-[1092px] px-4 sm:px-[33px]">
            <div className="max-w-2xl">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--blue-500)]">
                Hybrid Retrieval &amp; Q&amp;A
              </p>
              <h2
                className="mt-2 text-xl font-semibold tracking-tight text-[var(--gray-1000)] sm:text-[28px]"
                style={{ fontFamily: 'var(--lp-font-display)' }}
              >
                Built to verify files before answering.
              </h2>
              <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--gray-900)] sm:text-[13px]">
                Every question combines dense semantic embeddings, sparse
                keyword matching, and Gemini tool calls over the indexed file
                tree.
              </p>
            </div>

            <div className="mt-8 grid gap-5 sm:mt-10 lg:grid-cols-2">
              <div className="min-w-0 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-5 sm:p-6">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] text-[var(--blue-500)]">
                    <Search className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-[var(--gray-1000)] sm:text-[15px]">
                      Dense + Sparse Hybrid Search (RRF)
                    </h3>
                    <p className="truncate text-[11px] text-[var(--gray-700)]">
                      apps/api/src/services/retrieval.ts
                    </p>
                  </div>
                </div>

                <p className="mt-4 text-[12px] leading-relaxed text-[var(--gray-900)]">
                  AskRepo embeds your question with{' '}
                  <code className="rounded bg-[var(--gray-100)] px-1 py-0.5 text-[var(--gray-1000)]">
                    gemini-embedding-001
                  </code>{' '}
                  and extracts identifier tokens simultaneously, querying both
                  dense and sparse Pinecone vectors before fusing the top 8
                  chunks with Reciprocal Rank Fusion (
                  <code className="rounded bg-[var(--gray-100)] px-1 py-0.5 text-[var(--gray-1000)]">
                    k = 60
                  </code>
                  ).
                </p>

                <div className="mt-5 space-y-2 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] p-3.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2 text-[var(--gray-900)]">
                    <span className="truncate">
                      1. queryDenseCodeChunks(limit = 15)
                    </span>
                    <span className="shrink-0 text-[var(--blue-500)]">
                      vectorRank
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[var(--gray-900)]">
                    <span className="truncate">
                      2. querySparseCodeChunks(limit = 15)
                    </span>
                    <span className="shrink-0 text-[var(--blue-500)]">
                      keywordRank
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--gray-200)] pt-2 font-medium text-[var(--gray-1000)]">
                    <span className="truncate">
                      3. mergeWithRrf(k = 60, topN = 8)
                    </span>
                    <span className="shrink-0 text-emerald-600 dark:text-emerald-400">
                      rrfScore
                    </span>
                  </div>
                </div>
              </div>

              <div className="min-w-0 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-5 sm:p-6">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] text-[var(--blue-500)]">
                    <Wrench className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-[var(--gray-1000)] sm:text-[15px]">
                      Gemini Tool Calling &amp; Line Citations
                    </h3>
                    <p className="truncate text-[11px] text-[var(--gray-700)]">
                      apps/api/src/services/qa.service.ts
                    </p>
                  </div>
                </div>

                <p className="mt-4 text-[12px] leading-relaxed text-[var(--gray-900)]">
                  When retrieved chunks need broader context, Gemini invokes{' '}
                  <code className="rounded bg-[var(--gray-100)] px-1 py-0.5 text-[var(--gray-1000)]">
                    readFile
                  </code>{' '}
                  and{' '}
                  <code className="rounded bg-[var(--gray-100)] px-1 py-0.5 text-[var(--gray-1000)]">
                    listFiles
                  </code>{' '}
                  against reconstructed repository files, then streams Markdown
                  tokens with parsed file-and-line citations.
                </p>

                <div className="mt-5 space-y-2 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] p-3.5 text-[11px]">
                  <div className="flex items-center gap-2 text-[var(--gray-900)]">
                    <Terminal
                      className="h-3.5 w-3.5 shrink-0 text-[var(--blue-500)]"
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      readFile(path, startLine, endLine)
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[var(--gray-900)]">
                    <Layers
                      className="h-3.5 w-3.5 shrink-0 text-[var(--blue-500)]"
                      aria-hidden="true"
                    />
                    <span className="truncate">listFiles(directoryPrefix)</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--gray-200)] pt-2 font-medium text-[var(--gray-1000)]">
                    <span className="truncate">parseCitations(markdown)</span>
                    <span className="shrink-0 text-emerald-600 dark:text-emerald-400">
                      [file:L14-L34]
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Detailed Section 3: Interactive 3-Pane Workspace Preview with Red/Green Diff Logs */}
        <section
          id="workspace-preview"
          className="border-t border-[var(--gray-200)] bg-[var(--bg-100)] py-12 sm:py-20"
        >
          <div className="mx-auto max-w-[1092px] px-4 sm:px-[33px]">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
              <div className="max-w-2xl">
                <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--blue-500)]">
                  3-Pane Workspace
                </p>
                <h2
                  className="mt-2 text-xl font-semibold tracking-tight text-[var(--gray-1000)] sm:text-[28px]"
                  style={{ fontFamily: 'var(--lp-font-display)' }}
                >
                  Explorer, Code Viewer, and Chat side by side.
                </h2>
                <p className="mt-2 text-[12px] leading-relaxed text-[var(--gray-900)] sm:text-[13px]">
                  Inspect exact code fixes with red/green diff logs and click any
                  citation chip to jump directly to those lines.
                </p>
              </div>
              <Link
                to="/login"
                className="landing-btn landing-btn-outline self-start sm:self-auto"
              >
                Open workspace
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            <div className="mt-8 overflow-hidden rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-200)]">
              {/* Workspace Top Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--gray-200)] bg-[var(--bg-100)] px-3 py-2.5 text-[11px] sm:px-4">
                <div className="flex items-center gap-2 text-[var(--gray-1000)]">
                  <AskRepoLogo className="h-4 w-4 shrink-0" />
                  <span className="font-semibold">askrepo/askrepo</span>
                  <span className="rounded bg-[var(--gray-100)] px-1.5 py-0.5 text-[10px] text-[var(--gray-900)]">
                    main
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="text-rose-600 dark:text-rose-400">
                    -{currentPreviewFile.removedCount} removed
                  </span>
                  <span className="text-emerald-600 dark:text-emerald-400">
                    +{currentPreviewFile.addedCount} fixed
                  </span>
                </div>
              </div>

              <div className="grid lg:grid-cols-12">
                {/* Pane 1: File Explorer */}
                <div className="min-w-0 border-b border-[var(--gray-200)] bg-[var(--bg-100)] p-3 lg:col-span-3 lg:border-b-0 lg:border-r">
                  <div className="mb-2 text-[10px] font-medium uppercase tracking-wider text-[var(--gray-700)]">
                    Files
                  </div>
                  <div className="space-y-1">
                    {Object.values(PREVIEW_FILES).map((file) => {
                      const isSelected = file.path === currentPreviewFile.path;
                      const shortName = file.path.split('/').pop() ?? file.path;
                      return (
                        <button
                          key={file.path}
                          type="button"
                          onClick={() =>
                            selectPreviewCitation(
                              file.path,
                              file.highlightStart,
                              file.highlightEnd,
                            )
                          }
                          className={`landing-focus flex w-full cursor-pointer items-center justify-between gap-2 rounded-[5px] px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                            isSelected
                              ? 'bg-[var(--gray-100)] font-medium text-[var(--gray-1000)]'
                              : 'text-[var(--gray-900)] hover:bg-[var(--gray-100)]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <FileCode2
                              className={`h-3.5 w-3.5 shrink-0 ${
                                isSelected
                                  ? 'text-[var(--blue-500)]'
                                  : 'text-[var(--gray-700)]'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="truncate">{shortName}</span>
                          </span>
                          <span className="shrink-0 text-[10px] text-emerald-600 dark:text-emerald-400">
                            +{file.addedCount}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Pane 2: Code Viewer with Red/Green Diff Logs */}
                <div className="min-w-0 border-b border-[var(--gray-200)] bg-[var(--bg-200)] lg:col-span-5 lg:border-b-0 lg:border-r">
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--gray-200)] bg-[var(--bg-100)] px-3 py-2 text-[11px] sm:px-3.5">
                    <span className="min-w-0 truncate font-medium text-[var(--gray-1000)]">
                      {currentPreviewFile.path}
                    </span>
                    <span className="shrink-0 text-[10px] text-[var(--blue-500)]">
                      L{activeRange.start}–L{activeRange.end}
                    </span>
                  </div>
                  <div className="overflow-x-auto py-2 text-[11px] leading-[20px]">
                    {currentPreviewFile.lines.map((line) => {
                      const highlighted =
                        line.num >= activeRange.start &&
                        line.num <= activeRange.end;

                      let rowClass = 'border-l-2 border-transparent';
                      let marker = ' ';
                      let markerClass = 'text-[var(--gray-600)]';
                      let textClass = 'text-[var(--gray-1000)]';

                      if (line.kind === 'remove') {
                        rowClass =
                          'border-l-2 border-rose-500 bg-rose-500/10 dark:bg-rose-500/15';
                        marker = '-';
                        markerClass = 'text-rose-600 dark:text-rose-400';
                        textClass = 'text-rose-700 dark:text-rose-300';
                      } else if (line.kind === 'add') {
                        rowClass =
                          'border-l-2 border-emerald-500 bg-emerald-500/10 dark:bg-emerald-500/15';
                        marker = '+';
                        markerClass = 'text-emerald-600 dark:text-emerald-400';
                        textClass = 'text-emerald-800 dark:text-emerald-300';
                      } else if (highlighted) {
                        rowClass =
                          'border-l-2 border-[var(--blue-500)] bg-[var(--blue-500)]/10';
                      }

                      return (
                        <div
                          key={`${line.num}-${line.kind}`}
                          className={`flex px-2.5 sm:px-3 ${rowClass}`}
                        >
                          <span className="w-6 shrink-0 select-none text-[var(--gray-600)] tabular-nums sm:w-7">
                            {line.num}
                          </span>
                          <span
                            aria-hidden="true"
                            className={`w-4 shrink-0 select-none font-semibold ${markerClass}`}
                          >
                            {marker}
                          </span>
                          <span className={`whitespace-pre pr-3 ${textClass}`}>
                            {line.text || ' '}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Pane 3: Chat Panel */}
                <div className="min-w-0 flex flex-col justify-between bg-[var(--bg-100)] p-3.5 sm:p-4 lg:col-span-4">
                  <div className="space-y-3 text-[12px]">
                    <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--gray-700)]">
                      <MessageSquare
                        className="h-3 w-3 text-[var(--blue-500)]"
                        aria-hidden="true"
                      />
                      Grounded Chat
                    </div>

                    <div className="rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] px-3 py-2 text-[var(--gray-1000)]">
                      How does AskRepo chunk, rank, and cite code?
                    </div>

                    <div className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--gray-200)] bg-[var(--bg-200)] px-2.5 py-1 text-[10px] text-[var(--gray-900)]">
                      <Wrench
                        className="h-3 w-3 shrink-0 text-[var(--blue-500)]"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        readFile(&quot;retrieval.ts&quot;)
                      </span>
                    </div>

                    <p className="text-[12px] leading-relaxed text-[var(--gray-900)]">
                      Worker AST chunking extracts symbol ranges via
                      Tree-sitter, then{' '}
                      <code className="text-[var(--gray-1000)]">
                        mergeWithRrf
                      </code>{' '}
                      fuses dense and sparse hits before Gemini streams
                      clickable line citations:
                    </p>

                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          selectPreviewCitation(
                            'apps/api/src/services/retrieval.ts',
                            27,
                            33,
                          )
                        }
                        className="landing-focus cursor-pointer rounded-[4px] border border-[var(--gray-200)] bg-[var(--bg-200)] px-2 py-1 text-[11px] text-[var(--blue-500)] transition hover:bg-[var(--gray-100)]"
                      >
                        retrieval.ts:27-33
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          selectPreviewCitation(
                            'apps/api/src/services/qa.service.ts',
                            20,
                            27,
                          )
                        }
                        className="landing-focus cursor-pointer rounded-[4px] border border-[var(--gray-200)] bg-[var(--bg-200)] px-2 py-1 text-[11px] text-[var(--blue-500)] transition hover:bg-[var(--gray-100)]"
                      >
                        qa.service.ts:20-27
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          selectPreviewCitation(
                            'apps/worker/src/services/ast-chunker.ts',
                            46,
                            51,
                          )
                        }
                        className="landing-focus cursor-pointer rounded-[4px] border border-[var(--gray-200)] bg-[var(--bg-200)] px-2 py-1 text-[11px] text-[var(--blue-500)] transition hover:bg-[var(--gray-100)]"
                      >
                        ast-chunker.ts:46-51
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Detailed Section 4: Architecture, Isolation & Built Stack */}
        <section
          id="architecture"
          className="border-t border-[var(--gray-200)] bg-[var(--bg-200)] py-12 sm:py-20"
        >
          <div className="mx-auto max-w-[1092px] px-4 sm:px-[33px]">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="min-w-0 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-5">
                <div className="flex items-center gap-2 text-[var(--gray-1000)]">
                  <ShieldCheck
                    className="h-4 w-4 shrink-0 text-[var(--blue-500)]"
                    aria-hidden="true"
                  />
                  <h3 className="text-[14px] font-semibold">
                    Auth &amp; Session Store
                  </h3>
                </div>
                <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--gray-900)]">
                  Email/password accounts hashed with{' '}
                  <code className="text-[var(--gray-1000)]">crypto.scrypt</code>{' '}
                  plus optional GitHub OAuth, backed by SHA-256 session tokens
                  and HttpOnly{' '}
                  <code className="text-[var(--gray-1000)]">
                    askrepo_session
                  </code>{' '}
                  cookies in Redis.
                </p>
              </div>

              <div className="min-w-0 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-5">
                <div className="flex items-center gap-2 text-[var(--gray-1000)]">
                  <Database
                    className="h-4 w-4 shrink-0 text-[var(--blue-500)]"
                    aria-hidden="true"
                  />
                  <h3 className="text-[14px] font-semibold">
                    Shared Vectors, Private Chats
                  </h3>
                </div>
                <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--gray-900)]">
                  Public repositories indexed at the same commit SHA reuse one
                  shared Pinecone namespace while each user keeps an isolated
                  repo library and private chat session history.
                </p>
              </div>

              <div className="min-w-0 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-5">
                <div className="flex items-center gap-2 text-[var(--gray-1000)]">
                  <Layers
                    className="h-4 w-4 shrink-0 text-[var(--blue-500)]"
                    aria-hidden="true"
                  />
                  <h3 className="text-[14px] font-semibold">Monorepo Stack</h3>
                </div>
                <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--gray-900)]">
                  React 19, Vite, Tailwind CSS, and Shiki in{' '}
                  <code className="text-[var(--gray-1000)]">apps/web</code>;
                  Express 5 in{' '}
                  <code className="text-[var(--gray-1000)]">apps/api</code>;
                  BullMQ + Tree-sitter in{' '}
                  <code className="text-[var(--gray-1000)]">apps/worker</code>;
                  shared Zod schemas in{' '}
                  <code className="text-[var(--gray-1000)]">
                    packages/shared
                  </code>
                  .
                </p>
              </div>
            </div>

            {/* Bottom CTA */}
            <div className="mt-10 flex flex-col items-center justify-between gap-4 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-5 py-7 text-center sm:mt-12 sm:flex-row sm:px-6 sm:py-8 sm:text-left">
              <div>
                <h2
                  className="text-lg font-semibold tracking-tight text-[var(--gray-1000)]"
                  style={{ fontFamily: 'var(--lp-font-display)' }}
                >
                  Ready to index a repository?
                </h2>
                <p className="mt-1 text-[12px] text-[var(--gray-900)]">
                  Sign in with email or GitHub and paste any public GitHub URL.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Link
                  to="/login?mode=register"
                  className="landing-btn landing-btn-primary"
                >
                  Get started
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
                <Link to="/login" className="landing-btn landing-btn-outline">
                  Sign in
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-[var(--gray-200)] bg-[var(--bg-100)] py-6">
        <div className="mx-auto flex max-w-[1092px] flex-col items-start justify-between gap-4 px-4 text-[12px] text-[var(--gray-900)] sm:flex-row sm:items-center sm:px-[33px]">
          <div className="flex items-center gap-2 text-[var(--gray-1000)]">
            <AskRepoLogo className="h-5 w-5 shrink-0" />
            <span className="font-medium">AskRepo</span>
            <span className="text-[var(--gray-700)]">·</span>
            <span className="text-[var(--gray-900)]">AI Codebase Q&amp;A</span>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <a href="#pipeline" className="hover:text-[var(--gray-1000)]">
              Pipeline
            </a>
            <a href="#retrieval" className="hover:text-[var(--gray-1000)]">
              Retrieval
            </a>
            <Link to="/login" className="hover:text-[var(--gray-1000)]">
              Sign in
            </Link>
            <Link
              to="/login?mode=register"
              className="hover:text-[var(--gray-1000)]"
            >
              Create account
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
