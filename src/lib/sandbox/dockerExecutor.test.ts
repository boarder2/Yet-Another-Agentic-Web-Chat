import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createContainer: vi.fn() }));

vi.mock('dockerode', () => ({
  default: class {
    createContainer = mocks.createContainer;
    modem = { demuxStream: vi.fn() };
  },
}));

vi.mock('@/lib/config', () => ({
  getCodeExecutionConfig: () => ({
    dockerImage: 'node:24-alpine',
    dockerHost: 'unix:///var/run/docker.sock',
    timeoutSeconds: 30,
    memoryMb: 128,
    maxOutputChars: 50000,
  }),
}));

import { executeCode } from './dockerExecutor';

it('creates a locked-down container that logs nothing to the host', async () => {
  const stream = new PassThrough();
  stream.end();
  mocks.createContainer.mockResolvedValue({
    attach: async () => stream,
    start: async () => {},
    wait: async () => ({ StatusCode: 0 }),
    inspect: async () => ({ State: { OOMKilled: false } }),
    remove: async () => {},
  });

  await executeCode('1');

  expect(mocks.createContainer).toHaveBeenCalledWith(
    expect.objectContaining({
      User: '65532:65532',
      NetworkDisabled: true,
      HostConfig: expect.objectContaining({
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        ReadonlyRootfs: true,
        NetworkMode: 'none',
        LogConfig: { Type: 'none', Config: {} },
      }),
    }),
  );
});
