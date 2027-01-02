import js from '@eslint/js';
import tsPlugin from 'typescript-eslint';

export default [
  js.configs.recommended,
  ...tsPlugin.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'server.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      'no-undef': 'off',
      'no-empty': 'off',
      'no-useless-escape': 'off',
      'no-constant-condition': 'off',
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off',
      'prefer-const': 'warn',
    }
  },
  // PERMANENT DATABASE ARCHITECTURE BOUNDARY ENFORCEMENT (Master Rules A & B)
  // Rejects direct Dexie, dexie-react-hooks, idb-keyval, raw db/database imports, and direct
  // desktopApi.db.invoke calls everywhere outside explicitly approved persistence infrastructure.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/db/**',
      'src/store/commandBridge.ts',
      'src/store/asyncStorage.ts',
      'src/store/useAuthStore.ts',
      'src/services/backupService.ts',
      'src/services/documentService.ts',
      'src/services/localFolderBackupService.ts',
      'src/tests/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'dexie',
              message:
                'Direct Dexie imports are forbidden outside src/db/. Route all reads/writes through DatabaseProvider or canonicalDb.',
            },
            {
              name: 'dexie-react-hooks',
              message:
                'Direct dexie-react-hooks (useLiveQuery) bypasses Desktop SQLite. Use useCanonicalQuery / useLiveCanonicalQuery from src/hooks/useCanonicalQuery.',
            },
            {
              name: 'idb-keyval',
              message:
                'Direct idb-keyval access is forbidden in feature/UI/service code. Use DatabaseProvider.',
            },
          ],
          patterns: [
            {
              group: ['**/db/database', './db/database', '../db/database', '../../db/database', '../../../db/database', '../../../../db/database'],
              message:
                'Direct imports from src/db/database are forbidden outside approved persistence infrastructure. Use DatabaseProvider, canonicalDb, or canonicalPersistence.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "MemberExpression[property.name='invoke'][object.property.name='db'][object.object.property.name='desktopApi']",
          message:
            'Direct desktopApi.db.invoke calls are forbidden outside src/store/commandBridge.ts. Use DatabaseProvider.',
        },
        {
          selector:
            "CallExpression[callee.property.name='transaction'] > ArrowFunctionExpression[params.length=0]",
          message:
            'Legacy zero-argument .transaction() callbacks are forbidden. Accept an explicit scoped (tx) handle and perform all transactional reads/writes through tx.',
        },
        {
          selector:
            "CallExpression[callee.property.name='transaction'] > FunctionExpression[params.length=0]",
          message:
            'Legacy zero-argument .transaction() callbacks are forbidden. Accept an explicit scoped (tx) handle and perform all transactional reads/writes through tx.',
        },
      ],
    },
  },
  {
    files: ['electron/**/*.cjs', 'scripts/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        require: 'readonly',
        module: 'readonly',
        exports: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
      }
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'no-unused-vars': 'off',
      'no-undef': 'off',
      'no-empty': 'off',
      'prefer-const': 'warn',
    }
  },
  {
    ignores: ['Biddalok_Audit_Evidence/**', 
      'archive/**',
      'dist/**',
      'release/**',
      'node_modules/**',
      'Media/**',
      'biddalok_media/**',
      'scratch/**',
      'Biddalok - GitHub Ready/**',
      'Website Demo with CMS/**',
      'public/models/ort/**',
      '*.cjs',
      '*.js',
      'test-*.ts',
      'test_*.js',
      '.checkpoints/**',
    ]
  }
];
