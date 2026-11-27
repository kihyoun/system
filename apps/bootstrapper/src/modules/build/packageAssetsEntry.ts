import 'reflect-metadata';
import { checkoutRoot } from '../../common/runtime/installationPaths';
import { NestFactory } from '@nestjs/core';
import { BuildModule } from './build.module';
import { FirewallPackageAssetsError, PackageAssetsService } from './packageAssets.service';
export async function packageAssetsMain(root = checkoutRoot()): Promise<void> {
  const app = await NestFactory.createApplicationContext(BuildModule, { logger: false });
  try {
    app.get(PackageAssetsService).package(root);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  void packageAssetsMain().catch((error: unknown) => {
    console.error(
      error instanceof FirewallPackageAssetsError
        ? error.message
        : 'Package asset preparation failed.',
    );
    process.exitCode = 1;
  });
}
