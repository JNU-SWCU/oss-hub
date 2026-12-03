import { Injectable, Logger } from '@nestjs/common';
import { SHUTDOWN_DEADLINE_MS } from './shutdown-deadline.config';

@Injectable()
export class ShutdownDeadlineService {
  private readonly logger = new Logger(ShutdownDeadlineService.name);

  install(): () => void {
    const removeListeners = () => {
      process.off('SIGTERM', start);
      process.off('SIGINT', start);
    };
    const start = () => {
      removeListeners();
      setTimeout(() => {
        this.logger.error({ event: 'app.shutdown.deadline_exceeded' });
        process.exit(1);
      }, SHUTDOWN_DEADLINE_MS).unref();
    };
    process.on('SIGTERM', start);
    process.on('SIGINT', start);
    return removeListeners;
  }
}
