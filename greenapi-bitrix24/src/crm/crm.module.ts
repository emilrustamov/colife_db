import { Module } from "@nestjs/common";
import { Bitrix24Module } from "../bitrix24/bitrix24.module";
import { CrmWhatsappController } from "./crm-whatsapp.controller";

@Module({
	imports: [Bitrix24Module],
	controllers: [CrmWhatsappController],
})
export class CrmModule {}
