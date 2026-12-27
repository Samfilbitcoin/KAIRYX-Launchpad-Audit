module.exports = { testEnvironment: 'node', testTimeout: 300000, setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { diagnostics: false }] } };
