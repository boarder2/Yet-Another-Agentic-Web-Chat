import { NextRequest, NextResponse } from 'next/server';
import { WidgetProcessRequest } from '@/lib/types/api';
import {
  runLlmWidget,
  WidgetSourcesError,
} from '@/lib/dashboard/llmWidgetRunner';
import { getRequestClock } from '@/lib/clock';

export async function POST(request: NextRequest) {
  try {
    const body: WidgetProcessRequest = await request.json();

    // Validate required fields
    if (!body.prompt || !body.provider || !body.model) {
      return NextResponse.json(
        { error: 'Missing required fields: prompt, provider, model' },
        { status: 400 },
      );
    }

    return NextResponse.json(
      await runLlmWidget({
        sources: body.sources ?? [],
        prompt: body.prompt,
        provider: body.provider,
        model: body.model,
        tool_names: body.tool_names,
        theme: body.theme,
        clock: getRequestClock(request),
      }),
    );
  } catch (error) {
    if (error instanceof WidgetSourcesError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    console.error('Error processing widget:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
