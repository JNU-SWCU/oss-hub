import { Logger } from '@nestjs/common';
import { PrismaService } from './prisma.service';

describe('PrismaService shutdown', () => {
  afterEach(() => jest.restoreAllMocks());

  it('logs database disconnection after the connection is closed', async () => {
    const service = new PrismaService();
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    let finish!: () => void;
    const disconnect = jest.spyOn(service, '$disconnect').mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );

    const closed = service.onApplicationShutdown('SIGTERM');
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();

    finish();
    await closed;
    expect(log).toHaveBeenCalledWith({
      event: 'database.disconnected',
      signal: 'SIGTERM',
    });
  });

  it('stays silent when closed without a signal, as CLI commands do', async () => {
    const service = new PrismaService();
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    jest.spyOn(service, '$disconnect').mockResolvedValue(undefined);
    await service.onApplicationShutdown();
    expect(log).not.toHaveBeenCalled();
  });
});
