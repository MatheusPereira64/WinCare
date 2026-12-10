// Bluetooth do mini painel, como bluetoothDevices de system-tools.cjs (Electron):
// há rádio Bluetooth? quais aparelhos estão pareados e quais estão conectados?
// O Electron usava Get-PnpDevice no PowerShell; aqui é a mesma lista de
// dispositivos do Windows (SetupAPI), com as mesmas regras.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::core::{GUID, PCWSTR};
use windows::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
    SetupDiGetDeviceInstanceIdW, SetupDiGetDevicePropertyW, DIGCF_PRESENT, HDEVINFO,
    SETUP_DI_GET_CLASS_DEVS_FLAGS, SP_DEVINFO_DATA,
};
use windows::Win32::Devices::Properties::{
    DEVPKEY_Device_DeviceDesc, DEVPKEY_Device_FriendlyName, DEVPROPTYPE,
};
use windows::Win32::Foundation::DEVPROPKEY;

/** Classe "Bluetooth" do Gerenciador de Dispositivos. */
const CLASS_BLUETOOTH: GUID = GUID::from_u128(0xe0cbf06c_cd8b_4647_bb8a_263b43f0f974);
/** "Conectado" de um aparelho Bluetooth (o mesmo que o script do Electron lia). */
const KEY_CONNECTED: DEVPROPKEY = DEVPROPKEY {
    fmtid: GUID::from_u128(0x83da6326_97a6_4088_9453_a1923f573b29),
    pid: 15,
};

#[derive(Clone, Debug, PartialEq)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub connected: bool,
}

fn property(set: HDEVINFO, data: &SP_DEVINFO_DATA, key: &DEVPROPKEY) -> Option<Vec<u8>> {
    let mut kind = DEVPROPTYPE::default();
    let mut buf = vec![0u8; 1024];
    let mut size = 0u32;
    // SAFETY: buffer local; o Windows informa o tamanho usado.
    unsafe {
        SetupDiGetDevicePropertyW(
            set,
            data,
            key,
            &mut kind,
            Some(&mut buf),
            Some(&mut size),
            0,
        )
    }
    .ok()?;
    buf.truncate(size as usize);
    Some(buf)
}

fn wide_text(bytes: &[u8]) -> String {
    let wide: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .take_while(|c| *c != 0)
        .collect();
    String::from_utf16_lossy(&wide).trim().to_string()
}

/** Dispositivos da classe Bluetooth (`present`: só os ligados agora). */
fn list(present: bool) -> Vec<Device> {
    let flags = if present {
        DIGCF_PRESENT
    } else {
        SETUP_DI_GET_CLASS_DEVS_FLAGS(0)
    };
    // SAFETY: lista criada e destruída aqui.
    let Ok(set) =
        (unsafe { SetupDiGetClassDevsW(Some(&CLASS_BLUETOOTH), PCWSTR::null(), None, flags) })
    else {
        return vec![];
    };
    let mut out = Vec::new();
    for index in 0.. {
        let mut data = SP_DEVINFO_DATA {
            cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32,
            ..Default::default()
        };
        // SAFETY: data com cbSize preenchido.
        if unsafe { SetupDiEnumDeviceInfo(set, index, &mut data) }.is_err() {
            break;
        }
        let mut id_buf = [0u16; 512];
        let mut len = 0u32;
        // SAFETY: buffer local.
        let id =
            unsafe { SetupDiGetDeviceInstanceIdW(set, &data, Some(&mut id_buf), Some(&mut len)) }
                .ok()
                .map(|_| {
                    let end = id_buf.iter().position(|c| *c == 0).unwrap_or(id_buf.len());
                    String::from_utf16_lossy(&id_buf[..end])
                })
                .unwrap_or_default();
        let name = property(set, &data, &DEVPKEY_Device_FriendlyName)
            .or_else(|| property(set, &data, &DEVPKEY_Device_DeviceDesc))
            .map(|b| wide_text(&b))
            .unwrap_or_default();
        let connected = property(set, &data, &KEY_CONNECTED)
            .and_then(|b| b.first().copied())
            .is_some_and(|b| b != 0);
        out.push(Device {
            id,
            name,
            connected,
        });
    }
    // SAFETY: lista criada acima.
    let _ = unsafe { SetupDiDestroyDeviceInfoList(set) };
    out
}

/** Rádio: adaptador USB/PCI ou com nome de adaptador (a regra do Electron). */
pub fn is_radio(d: &Device) -> bool {
    let id = d.id.to_uppercase();
    let name = d.name.to_lowercase();
    id.starts_with("USB\\")
        || id.starts_with("PCI\\")
        || ["adapter", "radio", "wireless bluetooth"]
            .iter()
            .any(|w| name.contains(w))
}

/** Aparelho pareado (fone, mouse…): BTHENUM\Dev_… ou BTHLE\Dev_…. */
pub fn is_paired_device(d: &Device) -> bool {
    let id = d.id.to_uppercase();
    id.starts_with("BTHENUM\\DEV_") || id.starts_with("BTHLE\\DEV_")
}

/** Resposta da tela a partir das duas listas (pura, testada). */
pub fn summarize(present: &[Device], all: &[Device]) -> Value {
    let radio = present.iter().any(is_radio);
    // O mesmo aparelho aparece uma vez por perfil (áudio, controle…): fica um
    // por nome, mas um conectado nunca some.
    let mut seen = std::collections::HashSet::new();
    let mut devices: Vec<(String, bool)> = all
        .iter()
        .filter(|d| is_paired_device(d) && !d.name.is_empty())
        .filter(|d| {
            let key = d.name.to_lowercase();
            let repeated = seen.contains(&key);
            seen.insert(key);
            !repeated || d.connected
        })
        .map(|d| (d.name.clone(), d.connected))
        .collect();
    devices.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase()))
    });
    json!({
        "ok": true,
        "available": radio || !devices.is_empty(),
        "devices": devices
            .into_iter()
            .map(|(name, connected)| json!({ "name": name, "connected": connected }))
            .collect::<Vec<_>>(),
    })
}

static CACHE: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

/** Estado do Bluetooth (guardado por 30 s, como no Electron). */
pub fn status() -> Value {
    if let Some((at, value)) = CACHE.lock().unwrap().as_ref() {
        if at.elapsed() < Duration::from_secs(30) {
            return value.clone();
        }
    }
    let value = summarize(&list(true), &list(false));
    *CACHE.lock().unwrap() = Some((Instant::now(), value.clone()));
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(id: &str, name: &str, connected: bool) -> Device {
        Device {
            id: id.into(),
            name: name.into(),
            connected,
        }
    }

    #[test]
    fn radio_e_aparelhos() {
        let present = [dev(
            "USB\\VID_8087&PID_0026\\5&1",
            "Intel(R) Wireless Bluetooth(R)",
            false,
        )];
        let all = [
            present[0].clone(),
            dev(
                "BTHENUM\\{0000110B}_VID&0001\\7&A&0&DEV_AABB",
                "Fone JBL",
                false,
            ),
            dev("BTHENUM\\DEV_AABBCCDDEEFF\\7&1", "Fone JBL", true),
            dev("BTHLE\\DEV_112233445566\\7&2", "Mouse MX", false),
            dev("BTHENUM\\DEV_998877665544\\7&3", "Fone JBL", false),
            dev("BTHLE\\DEV_000000000000\\7&4", "", true),
        ];
        let out = summarize(&present, &all);
        assert_eq!(out["available"], true);
        assert_eq!(
            out["devices"],
            json!([
                { "name": "Fone JBL", "connected": true },
                { "name": "Mouse MX", "connected": false },
            ])
        );
        let none = summarize(&[], &[]);
        assert_eq!(
            (none["available"].clone(), none["devices"].clone()),
            (json!(false), json!([]))
        );
        assert!(is_radio(&dev("ROOT\\X", "Bluetooth Radio", false)));
        assert!(!is_radio(&dev("BTHENUM\\DEV_1", "Fone", false)));
    }
}
