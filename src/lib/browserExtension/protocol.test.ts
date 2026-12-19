import { describe, expect, it } from 'vitest';
import {
  parseCapturePayload,
  parseEmbedMessage,
  parseShellMessage,
} from './protocol';

const capture = {
  url: 'https://a.test',
  title: 'A',
  capturedAt: 1,
  html: '<p/>',
};

describe('parseCapturePayload', () => {
  it('requires exactly one of html or selection', () => {
    expect(parseCapturePayload(capture)).toEqual(capture);
    expect(
      parseCapturePayload({ ...capture, html: undefined, selection: 's' }),
    ).toEqual({
      url: 'https://a.test',
      title: 'A',
      capturedAt: 1,
      selection: 's',
    });
    expect(parseCapturePayload({ ...capture, selection: 's' })).toBeNull();
    expect(parseCapturePayload({ ...capture, html: undefined })).toBeNull();
    expect(parseCapturePayload({ ...capture, capturedAt: '1' })).toBeNull();
  });
});

describe('parseShellMessage', () => {
  it('accepts each well-formed message and strips unknown fields', () => {
    expect(
      parseShellMessage({ v: 1, type: 'hello', private: true, extra: 1 }),
    ).toEqual({
      v: 1,
      type: 'hello',
      private: true,
    });
    expect(
      parseShellMessage({
        v: 1,
        type: 'tabContext',
        url: 'about:blank',
        title: '',
        readable: false,
      }),
    ).toEqual({
      v: 1,
      type: 'tabContext',
      url: 'about:blank',
      title: '',
      readable: false,
    });
    expect(
      parseShellMessage({
        v: 1,
        type: 'start',
        prompt: 'Summarize',
        capture,
        autoSend: true,
      }),
    ).toEqual({
      v: 1,
      type: 'start',
      prompt: 'Summarize',
      capture,
      autoSend: true,
    });
    expect(
      parseShellMessage({
        v: 1,
        type: 'pageRead',
        approvalId: 'ap1',
        result: { denied: 'no' },
      }),
    ).toEqual({
      v: 1,
      type: 'pageRead',
      approvalId: 'ap1',
      result: { denied: 'no' },
    });
    expect(
      parseShellMessage({
        v: 1,
        type: 'pageRead',
        approvalId: 'ap1',
        result: { capture },
      }),
    ).toEqual({
      v: 1,
      type: 'pageRead',
      approvalId: 'ap1',
      result: { capture },
    });
  });

  it('drops malformed, unknown, and wrong-version messages', () => {
    for (const data of [
      null,
      'hello',
      { type: 'hello', private: true },
      { v: 2, type: 'hello', private: true },
      { v: 1, type: 'hello' },
      { v: 1, type: 'nope' },
      { v: 1, type: 'start', autoSend: 'yes' },
      { v: 1, type: 'start', autoSend: true, capture: { url: 'x' } },
      { v: 1, type: 'pageRead', approvalId: '', result: { denied: 'no' } },
      { v: 1, type: 'pageRead', approvalId: 'ap1', result: {} },
      { v: 1, type: 'requestPageRead', approvalId: 'ap1' },
    ]) {
      expect(parseShellMessage(data)).toBeNull();
    }
  });
});

describe('parseEmbedMessage', () => {
  it('accepts each well-formed message', () => {
    expect(parseEmbedMessage({ v: 1, type: 'ready', chatId: null })).toEqual({
      v: 1,
      type: 'ready',
      chatId: null,
    });
    expect(
      parseEmbedMessage({ v: 1, type: 'chatChanged', chatId: 'c1' }),
    ).toEqual({
      v: 1,
      type: 'chatChanged',
      chatId: 'c1',
    });
    expect(
      parseEmbedMessage({
        v: 1,
        type: 'requestPageRead',
        approvalId: 'ap1',
        reason: 'r',
      }),
    ).toEqual({
      v: 1,
      type: 'requestPageRead',
      approvalId: 'ap1',
      reason: 'r',
    });
    expect(parseEmbedMessage({ v: 1, type: 'runState', live: true })).toEqual({
      v: 1,
      type: 'runState',
      live: true,
    });
  });

  it('drops malformed and shell-direction messages', () => {
    for (const data of [
      { v: 1, type: 'ready' },
      { v: 1, type: 'chatChanged', chatId: '' },
      { v: 1, type: 'runState', live: 1 },
      { v: 1, type: 'requestPageRead', approvalId: 'ap1' },
      { v: 1, type: 'hello', private: false },
    ]) {
      expect(parseEmbedMessage(data)).toBeNull();
    }
  });
});
