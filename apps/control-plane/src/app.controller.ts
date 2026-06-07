import { Controller, Get } from '@nestjs/common';
import { type Health, healthSchema } from '@deckhand/contracts';

@Controller()
export class AppController {
  private readonly startedAt = Date.now();

  @Get('health')
  getHealth(): Health {
    return healthSchema.parse({
      status: 'ok',
      version: process.env.npm_package_version ?? '0.0.0',
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
    });
  }
}
