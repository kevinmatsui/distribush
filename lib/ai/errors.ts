/** Typed errors thrown by lib/ai. Messages never contain secrets or prompt text. */

export class AiCostCapError extends Error {
  readonly name = "AiCostCapError";
  constructor(
    readonly workspaceId: string,
    readonly capMicroUsd: number,
    readonly spentMicroUsd: number,
    readonly estimateMicroUsd: number,
  ) {
    super(
      `Monthly AI cost cap reached for this workspace: spent $${fmt(spentMicroUsd)} of $${fmt(capMicroUsd)} this month ` +
        `(next call estimated at up to $${fmt(estimateMicroUsd)}). Raise AI_MONTHLY_CAP_USD or wait until next month (UTC).`,
    );
  }
}

export class AiStructuredOutputError extends Error {
  readonly name = "AiStructuredOutputError";
  constructor(
    readonly promptName: string,
    readonly attempts: number,
    /** Validation problems ("path: message"), never the raw model output. */
    readonly issues: string[],
  ) {
    super(`AI output for prompt "${promptName}" failed validation after ${attempts} attempts: ${issues.join("; ")}`);
  }
}

export class AiProviderError extends Error {
  readonly name = "AiProviderError";
  constructor(
    readonly promptName: string,
    /** Already redacted. */
    readonly detail: string,
  ) {
    super(`AI provider call failed for prompt "${promptName}": ${detail}`);
  }
}

export class AiSecretLeakError extends Error {
  readonly name = "AiSecretLeakError";
  constructor(
    readonly promptName: string,
    readonly variableNames: string[],
  ) {
    super(
      `Refusing to send prompt "${promptName}": it contains the value of secret env variable(s) ${variableNames.join(", ")}.`,
    );
  }
}

function fmt(micro: number) {
  return (micro / 1_000_000).toFixed(4);
}
