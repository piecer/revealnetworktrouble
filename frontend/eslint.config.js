// Build-free modules and browser harnesses share the same correctness checks.
export default [{
  files: ['*.js', '*.cjs', '*.mjs'],
  rules: {
    'no-constant-condition': ['error', { checkLoops: false }],
    'no-dupe-keys': 'error',
    'no-func-assign': 'error',
    'no-unreachable': 'error',
    'no-unused-vars': ['error', { args: 'none', caughtErrorsIgnorePattern: '^_$' }]
  }
}];
