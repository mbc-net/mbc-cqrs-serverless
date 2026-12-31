import { Injectable, Module } from '@nestjs/common'

export interface Note {
  id: string
  tenantCode: string
  projectCode: string
  title: string
}

@Injectable()
export class NotesRepository {
  private readonly notes: Note[] = [
    { id: 'n1', tenantCode: 'T1', projectCode: 'P1', title: 'Getting started' },
    { id: 'n2', tenantCode: 'T1', projectCode: 'P1', title: 'Release notes' },
    { id: 'n3', tenantCode: 'T2', projectCode: 'P9', title: 'Other tenant' },
  ]

  search(tenantCode: string, projectCode: string, query: string): Note[] {
    const term = query.toLowerCase()
    return this.notes.filter(
      (note) =>
        note.tenantCode === tenantCode &&
        note.projectCode === projectCode &&
        note.title.toLowerCase().includes(term),
    )
  }
}

/** Exports the repository so the MCP module's tools can inject it */
@Module({ providers: [NotesRepository], exports: [NotesRepository] })
export class NotesModule {}
