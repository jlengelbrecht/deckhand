import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { DatabaseHealthService } from './health/db.health.js';

@Module({
  controllers: [AppController],
  providers: [DatabaseHealthService],
})
export class AppModule {}
