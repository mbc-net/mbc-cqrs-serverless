import { PartialType, PickType } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import {
  IsBoolean,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator'

import { DirectoryAttributes } from './directory-attributes.dto'

export class DirectoryUpdateAttributes extends PartialType(
  DirectoryAttributes,
) {}

export class DirectoryUpdateDto {
  /** @deprecated Ignored by the server; the caller's email is read from the JWT. */
  @IsString()
  @IsOptional()
  email?: string

  @IsString()
  @IsOptional()
  name?: string

  @IsBoolean()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsOptional()
  isDeleted?: boolean

  @Type(() => DirectoryUpdateAttributes)
  @ValidateNested()
  @IsOptional()
  attributes?: DirectoryUpdateAttributes

  constructor(partial: Partial<DirectoryUpdateDto>) {
    Object.assign(this, partial)
  }
}

export class DirectoryUpdatePermissionAttributes extends PartialType(
  PickType(DirectoryAttributes, ['permission', 'inheritance']),
) {}

export class DirectoryUpdatePermissionDto {
  /** @deprecated Ignored by the server; the caller's email is read from the JWT. */
  @IsString()
  @IsOptional()
  email?: string

  @Type(() => DirectoryUpdatePermissionAttributes)
  @ValidateNested()
  @IsOptional()
  attributes?: DirectoryUpdatePermissionAttributes

  constructor(partial: Partial<DirectoryUpdateDto>) {
    Object.assign(this, partial)
  }
}
