import { Logger } from '@nestjs/common';
import { SHUTDOWN_DEADLINE_MS } from './shutdown-deadline.config';
import { ShutdownDeadlineService } from './shutdown-deadline.service';

describe('shutdown deadline', () => {
  let removeListeners: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    removeListeners = new ShutdownDeadlineService().install();
  });

  afterEach(() => {
    removeListeners();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it.each(['SIGTERM', 'SIGINT'] as const)(
    'logs and exits after 25 seconds on %s using an unrefed timer',
    (signal) => {
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process exited');
      });
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const timer = jest.spyOn(global, 'setTimeout');

      process.emit(signal);
      process.emit(signal === 'SIGTERM' ? 'SIGINT' : 'SIGTERM');

      expect(SHUTDOWN_DEADLINE_MS).toBe(25_000);
      expect(timer).toHaveBeenCalledTimes(1);
      const handle = timer.mock.results[0]?.value as NodeJS.Timeout;
      expect(handle.hasRef()).toBe(false);
      jest.advanceTimersByTime(24_999);
      expect(exit).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();

      expect(() => jest.advanceTimersByTime(1)).toThrow('process exited');
      expect(log).toHaveBeenCalledWith({
        event: 'app.shutdown.deadline_exceeded',
      });
      expect(exit).toHaveBeenCalledWith(1);
    },
  );

  it('does not start a timer without a signal', () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process exited');
    });
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(2 * SHUTDOWN_DEADLINE_MS);
    expect(exit).not.toHaveBeenCalled();
  });
});
