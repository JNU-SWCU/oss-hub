import {
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { loadPrismaPoolConfig } from './prisma-pool.config';
import { loadPrismaQueryLintConfig } from './prisma-query-lint.config';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  constructor() {
    super({ adapter: new PrismaPg(loadPrismaPoolConfig()) });
    return loadPrismaQueryLintConfig().createLintedClient(this);
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}
