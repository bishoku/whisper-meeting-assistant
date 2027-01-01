use super::{Archive, Profile, Result};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
    rand::{SecureRandom, SystemRandom},
};
use rusqlite::OptionalExtension;
const ERR: &str = "voice.locked";
const DOMAIN: &[u8] = b"meeting-assistant/wespeaker-resnet34/v1";

#[cfg(target_os = "macos")]
fn key(create: bool) -> Result<Vec<u8>> {
    use security_framework::passwords::{get_generic_password, set_generic_password};
    let service = "com.bishokudev.meetingassistant.voice";
    let account = "local-v1";
    match get_generic_password(service, account) {
        Ok(k) => Ok(k),
        Err(e) if e.code() == -25300 && create => {
            let mut k = vec![0; 32];
            SystemRandom::new().fill(&mut k).map_err(|_| ERR)?;
            set_generic_password(service, account, &k).map_err(|_| ERR)?;
            Ok(k)
        }
        _ => Err(ERR.into()),
    }
}
#[cfg(not(target_os = "macos"))]
fn key(_: bool) -> Result<Vec<u8>> {
    Err(ERR.into())
}

fn cipher(key: &[u8]) -> Result<LessSafeKey> {
    Ok(LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, key).map_err(|_| ERR)?,
    ))
}
fn seal(profiles: &[Profile], key: &[u8]) -> Result<Vec<u8>> {
    let mut nonce = [0; 12];
    SystemRandom::new().fill(&mut nonce).map_err(|_| ERR)?;
    let mut bytes = serde_json::to_vec(profiles).map_err(|_| ERR)?;
    cipher(key)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(DOMAIN),
            &mut bytes,
        )
        .map_err(|_| ERR)?;
    let mut blob = nonce.to_vec();
    blob.append(&mut bytes);
    Ok(blob)
}
fn open(mut bytes: Vec<u8>, key: &[u8]) -> Result<Vec<Profile>> {
    if bytes.len() < 28 {
        return Err(ERR.into());
    }
    let (prefix, data) = bytes.split_at_mut(12);
    let plain = cipher(key)?
        .open_in_place(
            Nonce::try_assume_unique_for_key(prefix).map_err(|_| ERR)?,
            Aad::from(DOMAIN),
            data,
        )
        .map_err(|_| ERR)?;
    serde_json::from_slice(plain).map_err(|_| ERR.into())
}
pub fn load(store: &Archive) -> Result<Vec<Profile>> {
    let blob: Option<Vec<u8>> = store
        .db
        .lock()
        .map_err(super::error)?
        .query_row("SELECT payload FROM voice_vault WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()
        .map_err(super::error)?;
    match blob {
        Some(v) => open(v, &key(false)?),
        None => Ok(vec![]),
    }
}
pub fn save(store: &Archive, profiles: &[Profile]) -> Result<()> {
    if profiles.is_empty() {
        store
            .db
            .lock()
            .map_err(super::error)?
            .execute("DELETE FROM voice_vault", [])
            .map_err(super::error)?;
    } else {
        let blob = seal(profiles, &key(true)?)?;
        store
            .db
            .lock()
            .map_err(super::error)?
            .execute("INSERT OR REPLACE INTO voice_vault VALUES(1,?)", [blob])
            .map_err(super::error)?;
    }
    Ok(())
}
#[test]
fn encrypted_roundtrip() {
    let key = [42; 32];
    let p = Profile {
        id: "a".into(),
        name: "Example speaker".into(),
        samples: vec![("meeting".into(), vec![1.; 256])],
    };
    let blob = seal(&[p], &key).unwrap();
    assert!(!String::from_utf8_lossy(&blob).contains("Example speaker"));
    assert_eq!(open(blob.clone(), &key).unwrap()[0].name, "Example speaker");
    assert!(open(blob, &[1; 32]).is_err());
}
