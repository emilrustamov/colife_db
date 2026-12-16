import { Module } from "@nestjs/common";
import { OAuthController } from "./oauth.controller";
import { OauthService } from "./oauth.service";
import { Bitrix24Module } from "../bitrix24/bitrix24.module";

@Module({
	controllers: [OAuthController],
	providers: [OauthService],
	exports: [OauthService],
	imports: [Bitrix24Module],
})
export class OauthModule {}
