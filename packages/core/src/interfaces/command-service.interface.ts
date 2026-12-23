import {
  CommandInputModel,
  CommandModel,
  CommandPartialInputModel,
  DetailKey,
  ICommandOptions,
} from '.'

export interface ICommandService {
  /**
   * Publishes a command and processes it synchronously.
   *
   * @param {CommandInputModel} input - The complete command data to be published.
   * @param {ICommandOptions} options - Options for command execution, including context and additional parameters.
   * @returns {Promise<CommandModel|null>} The published command model, or `null` if the command was not updated (not dirty).
   * @throws {BadRequestException} If the item does not exist or the input version is invalid.
   * @throws {CommandAdmissionRejectedException} If an admission check fails.
   * @throws {CommandAdmissionContentionException} If the admission transaction loses a race.
   */
  publishSync(
    input: CommandInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null>

  /**
   * Publishes a command and processes it asynchronously.
   *
   * @param {CommandInputModel} input - The complete command data to be published.
   * @param {ICommandOptions} options - Options for command execution, including context and additional parameters.
   * @returns {Promise<CommandModel|null>} The published command model, or `null` if the command was not updated (not dirty).
   * @throws {BadRequestException} If the input version is invalid.
   * @throws {CommandAdmissionRejectedException} If an admission check fails.
   * @throws {CommandAdmissionContentionException} If the admission transaction loses a race.
   */
  publishAsync(
    input: CommandInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null>

  /**
   * Publishes a partial command and processes it synchronously.
   *
   * @param {CommandPartialInputModel} input - The partial data used to update the command item.
   * @param {ICommandOptions} options - Options for command execution, including context and additional parameters.
   * @returns {Promise<CommandModel|null>} The updated command model, or `null` if the command was not updated (not dirty).
   * @throws {BadRequestException} If the item does not exist for the provided keys.
   * @throws {CommandAdmissionRejectedException} If an admission check fails.
   * @throws {CommandAdmissionContentionException} If the admission transaction loses a race.
   */
  publishPartialUpdateSync(
    input: CommandPartialInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null>

  /**
   * Publishes a partial command and processes it asynchronously.
   *
   * @param {CommandPartialInputModel} input - The partial data used to update the command item.
   * @param {ICommandOptions} options - Options for command execution, including context and additional parameters.
   * @returns {Promise<CommandModel>} The updated command model after the publish operation.
   * @throws {BadRequestException} If the item does not exist for the provided keys.
   * @throws {CommandAdmissionRejectedException} If an admission check fails.
   * @throws {CommandAdmissionContentionException} If the admission transaction loses a race.
   */
  publishPartialUpdateAsync(
    input: CommandPartialInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel>

  /**
   * Update the ttl for the previous command. Only its `ttl` attribute is
   * written; its other attributes are not rewritten.
   *
   * @param {DetailKey} key - The primary and sort key details for the item.
   * @returns {Promise<any | null>} A promise resolving to the previous command with its new `ttl`, or `null` if there is no previous command.
   */
  updateTtl(key: DetailKey): Promise<any | null>
}
