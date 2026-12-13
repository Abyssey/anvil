// The workbench theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in workbench.settings.json and the generated workbench.settings.ts;
// change them with `astryx experimental theme editor set workbench ...`. Add your own changes below: they win over the settings.
import {defineTheme, defineSyntaxTheme} from '@astryxdesign/core/theme';
import {workbenchSettings} from './workbench.settings';

/**
 * Always-dark GitHub Dark-inspired syntax palette (WCAG AA >= 4.5:1 against #0d1117)
 * so fenced code blocks, tool outputs, file previews, and diffs stand out crisply
 * from light and dark prose surfaces alike.
 */
const workbenchSyntax = defineSyntaxTheme({
  name: 'workbench-github-dark',
  tokens: {
    keyword: '#ff7b72',
    string: '#a5d6ff',
    comment: '#8b949e',
    number: '#79c0ff',
    function: '#d2a8ff',
    type: '#ffa657',
    variable: '#e6edf3',
    operator: '#ff7b72',
    constant: '#79c0ff',
    tag: '#7ee787',
    attribute: '#79c0ff',
    property: '#79c0ff',
    punctuation: '#c9d1d9',
    background: '#0d1117',
    added: 'rgba(46, 160, 67, 0.24)',
    removed: 'rgba(248, 81, 73, 0.24)',
    'diff-header': '#161b22',
    'added-marker': '#56d364',
    'removed-marker': '#ff7b72',
  },
});

const SANS_FALLBACKS =
  '"Pretendard Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", system-ui, sans-serif';
const MONO_FALLBACKS = 'ui-monospace, Menlo, Monaco, Consolas, monospace';

export const workbenchTheme = defineTheme({
  extends: workbenchSettings,
  name: 'workbench',
  syntax: workbenchSyntax,
  typography: {
    scale: {
      base: 14,
      ratio: 1.2,
    },
    body: {
      family: 'Mona Sans Variable',
      fallbacks: SANS_FALLBACKS,
    },
    heading: {
      family: 'Mona Sans Variable',
      fallbacks: SANS_FALLBACKS,
      weights: {
        '1': '640',
        '2': '620',
        '3': '600',
        '4': '600',
        '5': '600',
        '6': '600',
      },
    },
    code: {
      family: 'Geist Mono Variable',
      fallbacks: MONO_FALLBACKS,
    },
  },
  tokens: {
    '--text-heading-1-leading': '1.26',
    '--text-heading-2-leading': '1.32',
    '--text-heading-3-leading': '1.38',
    '--text-heading-4-leading': '1.42',
    '--text-body-leading': '1.54',
    '--text-label-leading': '1.38',
    '--text-supporting-leading': '1.46',
    '--text-code-size': '0.8125rem',
    '--text-code-leading': '1.6',
  },
  components: {
    heading: {
      base: {
        fontStretch: '96%',
        letterSpacing: '-0.022em',
        wordSpacing: '0.01em',
        textWrap: 'balance',
        wordBreak: 'keep-all',
        overflowWrap: 'break-word',
        fontOpticalSizing: 'auto',
        textRendering: 'optimizeLegibility',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
      'level:1': {
        fontStretch: '95%',
        letterSpacing: '-0.028em',
      },
      'level:2': {
        fontStretch: '96%',
        letterSpacing: '-0.022em',
      },
      'level:3': {
        fontStretch: '97%',
        letterSpacing: '-0.016em',
      },
      'level:4': {
        fontStretch: '98%',
        letterSpacing: '-0.011em',
      },
    },
    text: {
      base: {
        fontStretch: '98%',
        wordBreak: 'keep-all',
        overflowWrap: 'break-word',
        fontOpticalSizing: 'auto',
        textRendering: 'optimizeLegibility',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
      'type:body': {
        letterSpacing: '-0.01em',
        wordSpacing: '0.012em',
        lineHeight: '1.54',
      },
      'type:label': {
        fontStretch: '97.5%',
        letterSpacing: '-0.012em',
        lineHeight: '1.38',
      },
      'type:supporting': {
        fontStretch: '98.5%',
        letterSpacing: '0.004em',
        lineHeight: '1.46',
        fontVariantNumeric: 'tabular-nums',
      },
      'type:code': {
        fontStretch: '100%',
        letterSpacing: '-0.01em',
      },
    },
    markdown: {
      base: {
        fontSize: '0.875rem',
        lineHeight: '1.54',
        fontStretch: '98%',
        letterSpacing: '-0.011em',
        wordSpacing: '0.015em',
        wordBreak: 'keep-all',
        overflowWrap: 'break-word',
        fontOpticalSizing: 'auto',
        textRendering: 'optimizeLegibility',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
        '--text-body-size': '0.875rem',
        '--text-body-leading': '1.54',
      },
      'density:compact': {
        fontSize: '0.8125rem',
        lineHeight: '1.5',
        letterSpacing: '-0.009em',
        wordSpacing: '0.012em',
        '--text-body-size': '0.8125rem',
        '--text-body-leading': '1.5',
      },
    },
    'markdown-heading': {
      base: {
        fontStretch: '96%',
        letterSpacing: '-0.022em',
        wordSpacing: '0.01em',
        textWrap: 'balance',
        wordBreak: 'keep-all',
        overflowWrap: 'break-word',
        fontOpticalSizing: 'auto',
        textRendering: 'optimizeLegibility',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
        marginBlockStart: '1.05lh',
        marginBlockEnd: '0.3lh',
      },
      'level:1': {
        fontStretch: '95%',
        letterSpacing: '-0.028em',
        marginBlockStart: '0.25lh',
        marginBlockEnd: '0.45lh',
      },
      'level:2': {
        fontStretch: '96%',
        letterSpacing: '-0.022em',
        marginBlockStart: '1.05lh',
        marginBlockEnd: '0.32lh',
      },
      'level:3': {
        fontStretch: '97%',
        letterSpacing: '-0.016em',
        marginBlockStart: '0.85lh',
        marginBlockEnd: '0.22lh',
      },
      'level:4': {
        fontStretch: '98%',
        letterSpacing: '-0.011em',
        marginBlockStart: '0.7lh',
        marginBlockEnd: '0.18lh',
      },
    },
    'markdown-paragraph': {
      base: {
        marginBlockStart: '0px',
        marginBlockEnd: 'var(--spacing-3)',
        lineHeight: '1.54',
        textWrap: 'pretty',
        wordBreak: 'keep-all',
        overflowWrap: 'break-word',
      },
      'density:compact': {
        marginBlockStart: '0px',
        marginBlockEnd: 'calc(var(--spacing-3) * 0.72)',
        lineHeight: '1.5',
      },
    },
    'markdown-list': {
      base: {
        marginBlockStart: '0px',
        marginBlockEnd: 'var(--spacing-3)',
        lineHeight: '1.52',
        letterSpacing: '-0.01em',
        wordSpacing: '0.014em',
        wordBreak: 'keep-all',
        overflowWrap: 'break-word',
        textWrap: 'pretty',
        '--text-body-size': '0.875rem',
        '--text-body-leading': '1.52',
        '--spacing-0-5': '0px',
        '--spacing-1': '0.1lh',
        '--spacing-2': '0.45em',
      },
      'density:compact': {
        marginBlockStart: '0px',
        marginBlockEnd: 'calc(var(--spacing-3) * 0.72)',
        lineHeight: '1.48',
        '--text-body-size': '0.8125rem',
        '--text-body-leading': '1.48',
        '--spacing-1': '0.08lh',
      },
    },
    table: {
      base: {
        '--spacing-3': '0.75rem',
      },
    },
    list: {
      'listStyle:disc': {
        '--spacing-3': '0px',
        '--spacing-4': '0.65em',
        '--spacing-2': '0.45em',
      },
      'listStyle:circle': {
        '--spacing-3': '0px',
        '--spacing-4': '0.65em',
        '--spacing-2': '0.45em',
      },
      'listStyle:decimal': {
        '--spacing-3': '0px',
        '--spacing-4': '1.35em',
        '--spacing-2': '0.45em',
      },
    },
    'markdown-blockquote': {
      base: {
        marginBlock: '0.65lh',
        paddingBlockStart: '0.08lh',
        paddingBlockEnd: '0px',
        paddingInlineStart: '0.9em',
        color: 'light-dark(#334155, #cbd5e1)',
        lineHeight: '1.54',
        letterSpacing: '-0.009em',
        wordSpacing: '0.014em',
        wordBreak: 'keep-all',
        textWrap: 'pretty',
        '--spacing-3': '0px',
      },
    },
    'markdown-codeblock': {
      base: {
        marginBlock: '0.65lh',
      },
    },
    'markdown-hr': {
      base: {
        marginBlock: '0.9lh',
      },
    },
    'code-block': {
      base: {
        colorScheme: 'dark',
        backgroundColor: '#0d1117',
        color: '#e6edf3',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: '#30363d',
        borderRadius: '8px',
        fontSize: '0.8125rem',
        lineHeight: '1.6',
        letterSpacing: '-0.012em',
        wordSpacing: '0em',
        wordBreak: 'normal',
        overflowWrap: 'normal',
        fontFeatureSettings: '"liga" 1, "calt" 1',
        '--text-code-size': '0.8125rem',
        '--text-code-leading': '1.6',
        '--spacing-3': '10px',
        '--spacing-4': '14px',
      },
      'size:sm': {
        borderRadius: '6px',
        fontSize: '0.75rem',
        lineHeight: '1.52',
        letterSpacing: '-0.01em',
        '--text-code-size': '0.75rem',
        '--text-code-leading': '1.52',
        '--spacing-3': '6px',
        '--spacing-4': '10px',
      },
    },
    'code-block-header': {
      base: {
        backgroundColor: '#161b22',
        borderBottomColor: '#30363d',
        color: '#c9d1d9',
        fontSize: '0.75rem',
        letterSpacing: '0.01em',
        '--spacing-2': '5px',
        '--spacing-4': '14px',
      },
    },
    'code-block-title': {
      base: {
        color: '#c9d1d9',
      },
    },
    'code-block-copy-button': {
      base: {
        color: '#c9d1d9',
      },
    },
    code: {
      base: {
        backgroundColor: 'light-dark(rgba(15, 23, 42, 0.06), rgba(148, 163, 184, 0.14))',
        borderWidth: '0px',
        color: 'light-dark(#1e3a5f, #93c5fd)',
        borderRadius: '4px',
        paddingBlock: '0.08em',
        paddingInline: '0.34em',
        fontSize: '0.88em',
        lineHeight: '1.35',
        fontStretch: '100%',
        letterSpacing: '-0.01em',
        wordSpacing: '0em',
        wordBreak: 'normal',
        overflowWrap: 'anywhere',
      },
    },
    'chat-message': {
      base: {
        gap: '10px',
      },
    },
    'chat-tool-calls': {
      base: {
        marginBlockStart: '0px',
      },
    },
    'chat-message-bubble': {
      'sender:user': {
        lineHeight: '1.58',
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        wordSpacing: '0.012em',
        wordBreak: 'keep-all',
      },
      'variant:ghost': {
        paddingInline: '0px',
        paddingBlock: '4px',
      },
    },
    'chat-message-metadata': {
      base: {
        marginBlockStart: '8px',
      },
    },
    'chat-composer-input': {
      base: {
        fontSize: '0.875rem',
        lineHeight: '1.54',
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        wordSpacing: '0.012em',
        wordBreak: 'keep-all',
      },
    },
    'collapsible-trigger': {
      base: {
        paddingBlock: '2px',
      },
    },
    'collapsible-content': {
      base: {
        paddingBlockStart: '4px',
        paddingBlockEnd: '6px',
      },
    },
    card: {
      base: {
        borderRadius: '12px',
      },
      'variant:muted': {
        borderRadius: '8px',
        paddingBlockStart: '6px',
        paddingBlockEnd: '8px',
        paddingInline: '12px',
        '--text-body-size': '0.84375rem',
        '--text-body-leading': '1.54',
        '--text-label-size': '0.8125rem',
        '--text-label-leading': '1.38',
        '--text-supporting-leading': '1.42',
        '--text-heading-4-size': '0.875rem',
        '--text-heading-4-leading': '1.38',
        '--text-heading-5-size': '0.8125rem',
        '--text-heading-5-leading': '1.38',
        '--text-heading-6-size': '0.78125rem',
        '--text-heading-6-leading': '1.38',
        '--spacing-2': '0.375rem',
        '--spacing-3': '0.5625rem',
        '--spacing-4': '0.8125rem',
      },
    },
    'text-input': {
      base: {
        borderRadius: '8px',
        fontStretch: '98%',
        letterSpacing: '-0.008em',
      },
      'size:sm': {
        borderRadius: '6px',
      },
    },
    'side-nav-item': {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.011em',
        lineHeight: '1.4',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
    },
    'side-nav-heading': {
      base: {
        fontStretch: '97%',
        letterSpacing: '0.015em',
      },
    },
    item: {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        lineHeight: '1.42',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
      selected: {
        backgroundColor: 'light-dark(rgba(15, 23, 42, 0.09), rgba(255, 255, 255, 0.13))',
        '--color-text-secondary': 'light-dark(#334155, #cbd5e1)',
      },
    },
    'list-item': {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        lineHeight: '1.42',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
    },
    'dropdown-menu-item': {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        lineHeight: '1.4',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
    },
    'command-palette-item': {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        lineHeight: '1.4',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
    },
    'tree-list-item': {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.009em',
        lineHeight: '1.42',
        fontFeatureSettings: '"ss01", "cv02", "cv11"',
      },
    },
    badge: {
      base: {
        fontStretch: '98%',
        letterSpacing: '0.006em',
        fontVariantNumeric: 'tabular-nums',
      },
    },
    'kbd-key': {
      base: {
        minWidth: '20px',
        height: '20px',
        borderRadius: '4px',
        fontVariantNumeric: 'tabular-nums',
      },
    },
    'segmented-control-item': {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.01em',
      },
      'size:sm': {
        minHeight: '24px',
      },
    },
    'tree-list': {
      base: {
        '--tree-list-indent': '16px',
      },
    },
    button: {
      base: {
        borderRadius: '6px',
        fontStretch: '97.5%',
        letterSpacing: '-0.012em',
        transitionProperty: 'transform, opacity, box-shadow',
      },
      'variant:destructive': {
        backgroundColor: 'light-dark(#dc2626, #dc2626)',
        color: '#ffffff',
      },
    },
    'chat-send-button': {
      base: {
        borderRadius: '9999px',
      },
    },
    tab: {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        transitionProperty: 'none',
      },
    },
    'tab-indicator': {
      base: {
        transitionProperty: 'opacity',
      },
    },
    selector: {
      base: {
        fontStretch: '98%',
        letterSpacing: '-0.01em',
        transitionProperty: 'transform, opacity, box-shadow',
      },
    },
    banner: {
      base: {
        alignItems: 'center',
      },
    },
  },
});
