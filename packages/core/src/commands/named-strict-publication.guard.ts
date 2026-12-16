import { Injectable, OnApplicationBootstrap } from '@nestjs/common'
import { ModulesContainer } from '@nestjs/core'
import { Module } from '@nestjs/core/injector/module'

import { DynamoDbService } from '../data-store/dynamodb.service'
import { StrictPublicationPort } from '../interfaces/strict-publication-port.interface'
import { CommandEventHandler } from './command.event.handler'
import { CommandService } from './command.service'
import { bindAdmissionSource } from './command-admission-source'
import { TableType } from './enums'
import { NamedStrictPublicationAdmission } from './named-strict-publication.admission'

// Internal metadata only. Never a public publisher or transport token.
export const NAMED_STRICT_PUBLICATION_DECLARATION = Symbol(
  'namedStrictPublicationDeclaration',
)

export interface NamedStrictPublicationDeclaration {
  readonly tableName: string
  readonly publisherToken: symbol
  readonly dataStoreToken: symbol
  readonly commandToken: symbol
  readonly admissionToken: symbol
  readonly registrationId: string
}

@Injectable()
export class NamedStrictPublicationGuard implements OnApplicationBootstrap {
  constructor(private readonly modules: ModulesContainer) {}

  onApplicationBootstrap(): void {
    const declarations: {
      module: Module
      declaration: NamedStrictPublicationDeclaration
      admission: NamedStrictPublicationAdmission | undefined
    }[] = []
    try {
      for (const module of this.modules.values()) {
        const wrapper = module.providers.get(
          NAMED_STRICT_PUBLICATION_DECLARATION,
        )
        if (!wrapper) continue
        const declaration =
          wrapper.instance as NamedStrictPublicationDeclaration
        const admission = module.providers.get(declaration.admissionToken)
          ?.instance as NamedStrictPublicationAdmission | undefined
        declarations.push({ module, declaration, admission })
      }
      // No graph is activated until every declaration in this app passes.
      for (const entry of declarations) this.validate(entry)
      for (const entry of declarations) entry.admission.activate()
    } catch {
      for (const entry of declarations) {
        if (entry.admission instanceof NamedStrictPublicationAdmission) {
          entry.admission.fail()
        }
      }
      // Nest close does not reach destroy hooks after a rejected init promise.
      // Each gate retains only its own factory-created transport.
      for (const entry of declarations) {
        try {
          if (entry.admission instanceof NamedStrictPublicationAdmission) {
            entry.admission.onModuleDestroy()
          }
        } catch {
          // Complete cleanup of the remaining owned clients before rejection.
        }
      }
      throw new Error('Invalid named strict publication registration')
    }
  }

  private owners(token: string | symbol): Module[] {
    return [...this.modules.values()].filter((module) =>
      module.providers.has(token),
    )
  }

  private validate({
    module,
    declaration,
    admission,
  }: {
    module: Module
    declaration: NamedStrictPublicationDeclaration
    admission: NamedStrictPublicationAdmission | undefined
  }): void {
    const reject = () => {
      throw new Error('Invalid named strict publication registration')
    }
    if (
      !(admission instanceof NamedStrictPublicationAdmission) ||
      !admission.canActivate()
    )
      reject()
    for (const token of [
      declaration.publisherToken,
      declaration.dataStoreToken,
    ]) {
      const owners = this.owners(token)
      if (owners.length !== 1 || owners[0] !== module) reject()
    }
    const normalWrapper = module.providers.get(CommandService)
    // The admission source must be one constructed singleton. A transient or
    // request-scoped provider exposes an unconstructed prototype here that
    // passes instanceof, so binding it would skip the application's hook.
    if (
      !normalWrapper ||
      normalWrapper.isTransient ||
      !normalWrapper.isDependencyTreeStatic()
    )
      reject()
    const normal = normalWrapper.instance as CommandService
    const strict = module.providers.get(declaration.commandToken)
      ?.instance as CommandService
    const store = module.providers.get(declaration.dataStoreToken)
      ?.instance as DynamoDbService
    const facade = module.providers.get(declaration.publisherToken)
      ?.instance as StrictPublicationPort
    if (
      !(normal instanceof CommandService) ||
      !(strict instanceof CommandService) ||
      normal === strict ||
      !(store instanceof DynamoDbService) ||
      store.isStrictInline !== true ||
      !admission.ownsTransport(store) ||
      !facade ||
      Object.getPrototypeOf(facade) !== null ||
      !Object.isFrozen(facade)
    )
      reject()
    const tableName = store.getTableName(
      declaration.tableName,
      TableType.COMMAND,
    )
    if (
      normal.tableName !== tableName ||
      strict.tableName !== tableName ||
      facade.tableName !== tableName
    )
      reject()
    // Bound here, not injected: the port stays inactive until every
    // declaration passes, so no publication runs before this binding.
    if (!bindAdmissionSource(strict, normal)) reject()
    const alias = `${declaration.tableName}_CommandEventHandler`
    const aliasOwners = this.owners(alias)
    const wrapper = module.providers.get(alias)
    if (
      aliasOwners.length !== 1 ||
      aliasOwners[0] !== module ||
      !wrapper?.isAlias ||
      wrapper.instance !== module.providers.get(CommandEventHandler)?.instance
    )
      reject()
  }
}
