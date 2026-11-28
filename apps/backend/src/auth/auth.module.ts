import { AuthFlowService } from './auth-flow.service';
import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { APP_GUARD } from '@nestjs/core';
import { LoginHistoryController } from './login-history.controller';
import { LoginHistoryRepository, AuthRepository } from './auth.repository';
import { LoginHistoryService, AuthService } from './auth.service';
import { AuthenticationGuard } from './authentication.guard';
import { AuthController } from './auth.controller';
import { GithubModule } from '../github/github.module';
import { SignupTokenService } from '../platform/signup-token.service';

@Module({
  imports: [UsersModule, GithubModule],
  controllers: [AuthController, LoginHistoryController],
  providers: [
    SignupTokenService,
    AuthFlowService,
    AuthService,
    AuthRepository,
    LoginHistoryRepository,
    LoginHistoryService,
    AuthenticationGuard,
    { provide: APP_GUARD, useExisting: AuthenticationGuard },
  ],
})
export class AuthModule {}
