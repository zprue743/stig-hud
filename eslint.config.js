import ghostvue from '@ghostvue/eslint-plugin'
import vue from 'eslint-plugin-vue'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/.nuxt/**', '**/.output/**', '**/dist/**', 'eval/**', 'docs/**', '.superpowers/**', 'packs/**'],
  },
  ...tseslint.configs.recommended,
  ...vue.configs['flat/recommended'].map((c) => ({ ...c, files: ['apps/web/**/*.vue'] })),
  { ...ghostvue.configs.recommended, files: ['apps/web/**/*.vue'] },
  {
    files: ['apps/web/**/*.vue'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
    rules: {
      'vue/multi-word-component-names': 'off',
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-self-closing': 'off',
    },
  },
  {
    // No polling in the browser: pages update from the live event stream (apps/web/app/composables/useLive.ts).
    files: ['apps/web/app/**/*.{ts,vue}'],
    rules: {
      'no-restricted-globals': ['error', { name: 'setInterval', message: 'Do not poll. Use useLive to react to server events.' }],
      'no-restricted-properties': ['error', { object: 'window', property: 'setInterval', message: 'Do not poll. Use useLive to react to server events.' }],
    },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
)
