import { ICommandOptions } from './command.options.interface'
import { CommandInputModel } from './command-input-model.interface'
import { CommandModel } from './command-model.interface'
import { DetailKey } from './detail-key.interface'

/** Server-owned tokens for an isolated publication graph within a normal module. */
export interface StrictPublicationRegistration {
  readonly publisherToken: symbol
  readonly dataStoreToken: symbol
}

/** Available after application initialization; never a processor service. */
export interface StrictPublicationPort {
  readonly tableName: string
  publishAsync(
    input: CommandInputModel,
    options: ICommandOptions,
  ): Promise<CommandModel | null>
  getItem(
    key: DetailKey,
    options?: Readonly<{ consistentRead?: true }>,
  ): Promise<CommandModel | undefined>
}
