import { All, Body, Controller, Post, Query, Req, Res } from "@nestjs/common";
import { Request, Response } from "express";
import { GreenApiLogger } from "@green-api/greenapi-integration";
import { Bitrix24Service } from "../bitrix24/bitrix24.service";

@Controller("crm")
export class CrmWhatsappController {
	private readonly logger = GreenApiLogger.getInstance(CrmWhatsappController.name);

	constructor(private readonly bitrix24Service: Bitrix24Service) {}

	/**
	 * Placement handler for CRM timeline button and detail tab.
	 */
	@All("whatsapp")
	async openWidget(
		@Req() req: Request,
		@Res() res: Response,
		@Body() body: Record<string, any>,
		@Query() query: Record<string, string>,
	) {
		res.setHeader("Content-Type", "text/html; charset=utf-8");
		res.setHeader("X-Frame-Options", "ALLOWALL");
		res.setHeader("Content-Security-Policy", "frame-ancestors *");

		if (req.method === "HEAD") {
			return res.status(200).send();
		}

		const placement = String(body.PLACEMENT || query.PLACEMENT || "");
		const placementOptionsRaw = body.PLACEMENT_OPTIONS || query.PLACEMENT_OPTIONS || "{}";
		let placementOptions: Record<string, any> = {};
		try {
			placementOptions = typeof placementOptionsRaw === "string"
				? JSON.parse(placementOptionsRaw)
				: placementOptionsRaw;
		} catch {
			placementOptions = {};
		}

		const lang = query.LANG || body.LANG || "ru";
		const html = this.renderWidgetHtml(placement, placementOptions, lang);
		return res.status(200).send(html);
	}

	/**
	 * Sends WhatsApp via Open Line connector and returns chat id to open messenger.
	 */
	@Post("whatsapp/send")
	async send(
		@Body() body: {
			domain?: string;
			phone?: string;
			message?: string;
			userId?: number | string;
			contactName?: string;
			entityTypeId?: number | string;
			entityId?: number | string;
		},
	) {
		const domain = String(body.domain || "").trim();
		const phone = String(body.phone || "").trim();
		const message = String(body.message || "").trim();
		const userId = Number(body.userId || 0);
		const contactName = String(body.contactName || "").trim();
		const entityTypeId = Number(body.entityTypeId || 0) || undefined;
		const entityId = Number(body.entityId || 0) || undefined;

		if (!domain || !phone || !message || !userId) {
			return {success: false, message: "domain, phone, message and userId are required"};
		}

		try {
			const result = await this.bitrix24Service.sendWhatsAppFromCrm(
				domain,
				phone,
				message,
				userId,
				contactName,
				entityTypeId,
				entityId,
			);
			return {
				success: true,
				message: "Message sent",
				chatId: result.chatId,
				sessionId: result.sessionId,
			};
		} catch (error: any) {
			this.logger.error(`CRM WhatsApp send failed: ${error.message}`);
			return {success: false, message: error.message || "Send failed"};
		}
	}

	/**
	 * Renders CRM WhatsApp compose widget.
	 */
	private renderWidgetHtml(
		placement: string,
		placementOptions: Record<string, any>,
		lang: string,
	): string {
		const isRu = lang === "ru";
		const t = {
			title: "GREEN-API WhatsApp",
			phone: isRu ? "Телефон" : "Phone",
			phoneManual: isRu ? "Или введите номер" : "Or enter phone",
			message: isRu ? "Сообщение" : "Message",
			send: isRu ? "Отправить" : "Send",
			loading: isRu ? "Загрузка…" : "Loading…",
			noPhone: isRu ? "Телефон не найден — введите вручную" : "No phone found — enter manually",
			sent: isRu ? "Отправлено — открываю открытую линию" : "Sent — opening Open Line",
			error: isRu ? "Ошибка" : "Error",
		};

		return `<!DOCTYPE html>
<html lang="${isRu ? "ru" : "en"}">
<head>
	<meta charset="UTF-8"/>
	<title>${t.title}</title>
	<script src="//api.bitrix24.com/api/v1/"></script>
	<style>
		body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;margin:0;padding:20px;background:#f5f7fb;color:#1f2937}
		.card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 8px 24px rgba(15,23,42,.08);max-width:520px;margin:0 auto}
		h1{font-size:18px;margin:0 0 16px}
		label{display:block;font-size:12px;color:#6b7280;margin:12px 0 6px}
		select,textarea,input,button{width:100%;box-sizing:border-box;font:inherit}
		select,textarea,input{border:1px solid #d1d5db;border-radius:8px;padding:10px 12px}
		textarea{min-height:120px;resize:vertical}
		button{margin-top:16px;background:#25D366;color:#fff;border:0;border-radius:8px;padding:12px 16px;font-weight:600;cursor:pointer}
		button:disabled{opacity:.6;cursor:default}
		.status{margin-top:12px;font-size:13px}
		.status.ok{color:#15803d}.status.err{color:#b91c1c}.status.hint{color:#6b7280}
	</style>
</head>
<body>
	<div class="card">
		<h1>${t.title}</h1>
		<div id="content">${t.loading}</div>
	</div>
	<script>
		const serverPlacement = ${JSON.stringify(placement)};
		const placementOptions = ${JSON.stringify(placementOptions)};
		const labels = ${JSON.stringify(t)};

		function setStatus(text, kind) {
			const el = document.getElementById('status');
			if (!el) return;
			el.className = 'status ' + (kind || '');
			el.textContent = text;
		}

		function resolveEntity(placementCode, options) {
			const entityId = Number(options.entityId || options.ID || 0);
			if (options.entityTypeId) {
				return {entityTypeId: Number(options.entityTypeId), entityId};
			}
			const code = String(placementCode || '');
			let entityTypeId = 0;
			if (code.indexOf('CRM_LEAD_') === 0) entityTypeId = 1;
			else if (code.indexOf('CRM_DEAL_') === 0) entityTypeId = 2;
			else if (code.indexOf('CRM_CONTACT_') === 0) entityTypeId = 3;
			else if (code.indexOf('CRM_COMPANY_') === 0) entityTypeId = 4;
			return {entityTypeId, entityId};
		}

		function normalizePhones(list, prefix) {
			if (!Array.isArray(list)) return [];
			return list
				.filter((item) => item && item.VALUE)
				.map((item) => {
					const digits = String(item.VALUE).replace(/\\D/g, '');
					const type = item.VALUE_TYPE ? item.VALUE_TYPE + ': ' : '';
					const label = (prefix ? prefix + ' — ' : '') + type + item.VALUE;
					return {value: digits, label};
				})
				.filter((item) => item.value);
		}

		function callMethod(method, params) {
			return new Promise((resolve, reject) => {
				BX24.callMethod(method, params, (result) => {
					if (result.error()) return reject(result.error());
					resolve(result.data());
				});
			});
		}

		async function loadPhones(entityTypeId, entityId) {
			if (!entityTypeId || !entityId) return [];

			if (entityTypeId === 3) {
				const contact = await callMethod('crm.contact.get', {id: entityId});
				return normalizePhones(contact.PHONE);
			}
			if (entityTypeId === 1) {
				const lead = await callMethod('crm.lead.get', {id: entityId});
				return normalizePhones(lead.PHONE);
			}
			if (entityTypeId === 4) {
				const company = await callMethod('crm.company.get', {id: entityId});
				return normalizePhones(company.PHONE);
			}
			if (entityTypeId === 2) {
				const phones = [];
				const deal = await callMethod('crm.deal.get', {id: entityId});
				let contactIds = [];
				try {
					const items = await callMethod('crm.deal.contact.items.get', {id: entityId});
					contactIds = (items || []).map((item) => item.CONTACT_ID).filter(Boolean);
				} catch (e) {}
				if (!contactIds.length && deal.CONTACT_ID) {
					contactIds = [deal.CONTACT_ID];
				}
				for (const contactId of contactIds) {
					const contact = await callMethod('crm.contact.get', {id: contactId});
					const name = [contact.NAME, contact.LAST_NAME].filter(Boolean).join(' ') || ('#' + contactId);
					phones.push(...normalizePhones(contact.PHONE, name));
				}
				if (deal.COMPANY_ID) {
					const company = await callMethod('crm.company.get', {id: deal.COMPANY_ID});
					phones.push(...normalizePhones(company.PHONE, company.TITLE || 'Company'));
				}
				const seen = {};
				return phones.filter((item) => {
					if (seen[item.value]) return false;
					seen[item.value] = true;
					return true;
				});
			}
			return [];
		}

		function renderForm(phones, domain, userId, entityTypeId, entityId) {
			const hasPhones = phones.length > 0;
			const options = phones.map((p) => '<option value="' + p.value + '" data-label="' + String(p.label).replace(/"/g, '&quot;') + '">' + p.label + '</option>').join('');
			document.getElementById('content').innerHTML = \`
				\${hasPhones ? '<label>' + labels.phone + '</label><select id="phoneSelect">' + options + '</select>' : '<div class="status hint">' + labels.noPhone + '</div>'}
				<label>\${hasPhones ? labels.phoneManual : labels.phone}</label>
				<input id="phoneManual" type="text" placeholder="+971..." />
				<label>\${labels.message}</label>
				<textarea id="message" placeholder="Colife test"></textarea>
				<button id="sendBtn" type="button">\${labels.send}</button>
				<div id="status" class="status"></div>
			\`;
			document.getElementById('sendBtn').onclick = async () => {
				const manual = (document.getElementById('phoneManual').value || '').replace(/\\D/g, '');
				const select = hasPhones ? document.getElementById('phoneSelect') : null;
				const selected = select ? (select.value || '') : '';
				const phone = manual || selected;
				const contactName = select && select.selectedOptions && select.selectedOptions[0]
					? select.selectedOptions[0].textContent
					: '';
				const message = document.getElementById('message').value.trim();
				if (!phone || !message || !userId) return;
				const btn = document.getElementById('sendBtn');
				btn.disabled = true;
				try {
					const response = await fetch('/crm/whatsapp/send', {
						method: 'POST',
						headers: {'Content-Type': 'application/json'},
						body: JSON.stringify({domain, phone, message, userId, contactName, entityTypeId, entityId}),
					});
					const data = await response.json();
					if (data.success) {
						setStatus(labels.sent, 'ok');
						document.getElementById('message').value = '';
						if (data.chatId && BX24.im && BX24.im.openMessenger) {
							BX24.im.openMessenger('chat' + data.chatId);
						}
					} else {
						setStatus(labels.error + ': ' + (data.message || ''), 'err');
					}
				} catch (e) {
					setStatus(labels.error, 'err');
				} finally {
					btn.disabled = false;
				}
			};
		}

		BX24.init(async () => {
			try {
				const info = BX24.placement.info ? BX24.placement.info() : null;
				const placementCode = (info && info.placement) || serverPlacement || '';
				const options = (info && info.options) || placementOptions || {};
				const domain = BX24.getDomain();
				const auth = BX24.getAuth ? BX24.getAuth() : {};
				const userId = Number((auth && auth.user_id) || 0);
				const entity = resolveEntity(placementCode, options);
				const phones = await loadPhones(entity.entityTypeId, entity.entityId);
				renderForm(phones, domain, userId, entity.entityTypeId, entity.entityId);
				if (BX24.fitWindow) BX24.fitWindow();
				if (BX24.resizeWindow) BX24.resizeWindow(560, 480);
			} catch (e) {
				document.getElementById('content').innerHTML = '<div class="status err">' + labels.error + '</div>';
			}
		});
	</script>
</body>
</html>`;
	}
}
