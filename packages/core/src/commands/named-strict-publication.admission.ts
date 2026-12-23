import { OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common'

import { DynamoDbService } from '../data-store/dynamodb.service'

/** Private to one registration. No process-global state or deferred sends. */
export class NamedStrictPublicationAdmission implements OnModuleDestroy {
  private state: 'Pending' | 'Active' | 'Failed' | 'Closed' = 'Pending'
  private ownedStore?: DynamoDbService

  ownTransport(store: DynamoDbService): void {
    if (this.ownedStore || this.state !== 'Pending') {
      throw new Error('Invalid named strict publication registration')
    }
    this.ownedStore = store
  }

  ownsTransport(store: unknown): boolean {
    return this.ownedStore !== undefined && this.ownedStore === store
  }

  assertActive(): void {
    if (this.state !== 'Active') {
      throw new ServiceUnavailableException(
        'Named strict publication is unavailable',
      )
    }
  }

  canActivate(): boolean {
    return this.state === 'Pending' || this.state === 'Active'
  }

  activate(): void {
    if (!this.canActivate()) {
      throw new Error('Invalid named strict publication registration')
    }
    this.state = 'Active'
  }

  fail(): void {
    if (this.state !== 'Closed') this.state = 'Failed'
  }

  close(): void {
    this.state = 'Closed'
  }

  onModuleDestroy(): void {
    this.close()
    this.ownedStore?.onModuleDestroy()
  }
}

/** Guards even direct native sends before credentials or transport resolution. */
export function guardNamedStrictTransport(
  store: DynamoDbService,
  admission: NamedStrictPublicationAdmission,
): void {
  admission.ownTransport(store)
  store.client.middlewareStack.add(
    (next) => async (args) => {
      admission.assertActive()
      return next(args)
    },
    {
      step: 'initialize',
      priority: 'high',
      name: 'namedStrictPublicationAdmission',
    },
  )
  const destroy = store.onModuleDestroy.bind(store)
  store.onModuleDestroy = () => {
    admission.close()
    try {
      destroy()
    } catch {
      throw new ServiceUnavailableException(
        'Named strict publication is unavailable',
      )
    }
  }
}
