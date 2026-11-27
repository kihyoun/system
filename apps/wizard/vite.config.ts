import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { readWizardBuildMetadata } from './src/runtime/buildMetadata.ts';

const metadata = () => {
  let bytes: string;
  try {
    bytes = readFileSync(new URL('./.wizard-build-input.json', import.meta.url), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const value = readWizardBuildMetadata(JSON.parse(bytes));
  if (!value) throw Error('Invalid Wizard build metadata input');
  return value;
};

const wizardBuild = metadata();

export default defineConfig({
  define: { __WIZARD_BUILD_METADATA__: JSON.stringify(wizardBuild) },
  plugins: [
    react(),
    {
      name: 'wizard-build-metadata',
      apply: 'build',
      generateBundle() {
        if (wizardBuild) {
          this.emitFile({
            type: 'asset',
            fileName: 'wizard-build.json',
            source: JSON.stringify(wizardBuild) + '\n',
          });
        }
      },
    },
  ],
  build: { outDir: 'build' },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/setupTests.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    maxWorkers: 2,
    restoreMocks: true,
  },
});
