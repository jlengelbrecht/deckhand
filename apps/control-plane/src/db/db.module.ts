import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';

/** Provides the shared {@link PrismaService} application-wide. */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class DbModule {}
