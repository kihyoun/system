import { Module } from '@nestjs/common';
import { ManagedChildProcess } from '../../common/runtime/managedChild';
import { RuntimeService } from './runtime.service';

@Module({
  providers: [RuntimeService, ManagedChildProcess],
  exports: [RuntimeService, ManagedChildProcess],
})
export class RuntimeModule {}
