import { IsEmail, IsOptional, IsString } from 'class-validator'

export class DirectoryRenameDto {
  @IsString()
  name: string

  /** @deprecated Ignored by the server; the caller's email is read from the JWT. */
  @IsString()
  @IsEmail()
  @IsOptional()
  email?: string

  constructor(partial: Partial<DirectoryRenameDto>) {
    Object.assign(this, partial)
  }
}
