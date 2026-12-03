import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execFile } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';

describe('HTTP shutdown', () => {
  it('keeps an in-flight request alive until its handler finishes', async () => {
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let handlerFinished = false;

    @Controller()
    class SlowController {
      @Get()
      async handle(): Promise<string> {
        start();
        await setTimeout(300);
        handlerFinished = true;
        return 'completed';
      }
    }

    const moduleRef = await Test.createTestingModule({
      controllers: [SlowController],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.enableShutdownHooks();
    let closed: Promise<void> | undefined;
    try {
      await app.listen(0, '127.0.0.1');
      const response = fetch(await app.getUrl(), {
        headers: { connection: 'close' },
        signal: AbortSignal.timeout(4_000),
      }).then(async (result) => ({
        status: result.status,
        body: await result.text(),
      }));
      await Promise.race([started, response]);
      expect(handlerFinished).toBe(false);
      closed = app.close();
      const assertCloseOrder = closed.then(() =>
        expect(handlerFinished).toBe(true),
      );

      await Promise.all([
        expect(response).resolves.toEqual({ status: 200, body: 'completed' }),
        assertCloseOrder,
      ]);
    } finally {
      await (closed ?? app.close());
    }
  });

  it('lets Nest re-send SIGTERM and terminate normally after shutdown', async () => {
    const script = `
      const { Test } = require('@nestjs/testing');
      const { ShutdownDeadlineService } = require('./src/platform/shutdown-deadline.service');
      (async () => {
        const moduleRef = await Test.createTestingModule({
          providers: [{ provide: 'observer', useValue: {
            onApplicationShutdown: () => console.log('shutdown finished'),
          } }],
        }).compile();
        const app = moduleRef.createNestApplication({ logger: false });
        new ShutdownDeadlineService().install();
        app.enableShutdownHooks();
        await app.listen(0, '127.0.0.1');
        process.kill(process.pid, 'SIGTERM');
      })().catch((error) => { console.error(error); process.exit(1); });`;
    const result = await new Promise<{
      signal: string | null | undefined;
      stdout: string;
      stderr: string;
    }>((resolve) => {
      execFile(
        process.execPath,
        ['-r', 'ts-node/register/transpile-only', '-e', script],
        { cwd: `${__dirname}/..`, timeout: 5_000, killSignal: 'SIGKILL' },
        (error, stdout, stderr) =>
          resolve({ signal: error?.signal, stdout, stderr }),
      );
    });
    expect(result).toEqual({
      signal: 'SIGTERM',
      stdout: 'shutdown finished\n',
      stderr: '',
    });
  }, 7_000);
});
