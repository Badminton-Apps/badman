/** What a step returns to stop the rest of the process. */
export type StopProcess = { stop: true };

export class ProcessStep<T = void> {
  private _data?: T;
  private _ran = false;
  constructor(
    public name: string,
    public execute: (args?: unknown) => Promise<T>
  ) {}

  public async executeStep(args?: unknown): Promise<boolean> {
    this._data = await this.execute(args);
    this._ran = true;

    // A step stops the process by returning `{ stop: true }`.
    return (this._data as { stop?: boolean } | undefined)?.stop ?? false;
  }

  getData<Y>(): Y {
    if (!this._ran) {
      throw new Error("Step hasn't been executed yet");
    }
    return this._data as unknown as Y;
  }
}
