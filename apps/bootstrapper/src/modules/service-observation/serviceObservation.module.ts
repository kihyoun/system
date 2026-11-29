import { Module } from '@nestjs/common';
import { ManagedChildProcess } from '../../common/runtime/managedChild';
import { observationProcess, ServiceObservationService } from './serviceObservation.service';

@Module({
  providers: [
    { provide: observationProcess, useClass: ManagedChildProcess },
    ServiceObservationService,
  ],
  exports: [ServiceObservationService],
})
export class ServiceObservationModule {}
