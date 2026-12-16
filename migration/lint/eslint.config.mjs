// The rule set: what the published "lint for AI-written code" guides agree on
// that applies to plain JavaScript. Size and branching limits first, then the
// shortcuts that hide errors. Counts are held by baseline.json (see check.mjs).
import globals from 'globals';
import html from 'eslint-plugin-html';

const limits = {
  complexity: ['error', 15],
  'max-depth': ['error', 4],
  'max-params': ['error', 4],
  'max-lines-per-function': ['error', { max: 80, skipComments: true, skipBlankLines: true }],
  'max-nested-callbacks': ['error', 3]
};
const honesty = {
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-unreachable': 'error',
  'no-empty': 'error',
  'no-useless-catch': 'error',
  'no-throw-literal': 'error',
  'no-else-return': 'error',
  'no-fallthrough': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-else-if': 'error',
  'no-constant-condition': 'error',
  'default-case-last': 'error'
};
const language = { ecmaVersion: 2024 };

export default [
  { ignores: ['**/vendor/**', '**/minipaint/**', '**/pyodide/**', '**/asset-manifest.js', '**/official-tags.js', '**/.build/**', '**/lint/**'] },
  { linterOptions: { reportUnusedDisableDirectives: 'off' } },
  {
    files: ['worker/*.js'],
    languageOptions: { ...language, sourceType: 'module', globals: { ...globals.serviceworker, FixedLengthStream: 'readonly' } },
    rules: { ...limits, ...honesty, 'no-undef': 'error' }
  },
  {
    // Browser scripts share names through window, so undefined names and
    // unused top-level functions cannot be judged one file at a time.
    files: ['assets/*.js', 'assets/iconforge/*.js'],
    languageOptions: { ...language, sourceType: 'script', globals: globals.browser },
    rules: { ...limits, ...honesty, 'no-unused-vars': ['error', { vars: 'local', args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }] }
  },
  {
    files: ['assets/iconforge/*.js'],
    languageOptions: { sourceType: 'module' }
  },
  {
    files: ['*.html'],
    plugins: { html },
    languageOptions: { ...language, sourceType: 'script', globals: globals.browser },
    rules: { ...limits, ...honesty, 'no-unused-vars': ['error', { vars: 'local', args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }] }
  }
];
