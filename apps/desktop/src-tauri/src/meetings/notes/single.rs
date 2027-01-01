use super::*;
#[derive(Default)]
pub(super) struct Local {
    pub data: Value,
    pub snapshot: Value,
    pub sent: Vec<Value>,
}
impl Local {
    pub fn row(&self, i: usize) -> Value {
        let l = &self.data["segments"][i];
        json!({"id":i+1,"at":l["start_ms"],"end":l["end_ms"],"speaker":person(&self.data,l),"text":l["text"]})
    }
    pub fn run(&mut self, name: &str, args: &Value) -> Value {
        let lines = array(&self.data["segments"]);
        let number = |key: &str, default: f64| args[key].as_f64().unwrap_or(default);
        let start = number("start_sec", 0.) * 1000.;
        let end = number("end_sec", f64::INFINITY) * 1000.;
        if name == "get_time_range" && (end <= start || end - start > 300000.) {
            return json!({"error":"Use seconds, up to 300 seconds"});
        }
        if name == "get_meeting_stats" {
            let mut by = std::collections::BTreeMap::<String, u64>::new();
            for l in lines {
                *by.entry(text(l, "speaker_id")).or_default() += l["end_ms"]
                    .as_u64()
                    .unwrap_or(0)
                    .saturating_sub(l["start_ms"].as_u64().unwrap_or(0));
            }
            let total = by.values().sum::<u64>().max(1);
            return json!({"durationSeconds":self.data["durationMs"].as_f64().unwrap_or(0.)/1000.,"speakers":by.iter().map(|(id,ms)|json!({"id":id,"name":self.data["names"][id],"seconds":*ms as f64/1000.,"percentOfSpeech":100.*(*ms as f64)/total as f64})).collect::<Vec<_>>()});
        }
        let sample = name == "get_topic_timeline";
        if sample {
            let mut topics: Vec<_> = array(&self.snapshot["topics"])
                .iter()
                .filter(|t| t["at"].is_number())
                .collect();
            topics.sort_by_key(|t| t["at"].as_u64());
            if !topics.is_empty() {
                return json!(topics.iter().enumerate().map(|(i,t)|json!({"topic":t["text"],"start_sec":t["at"].as_f64().unwrap_or(0.)/1000.,"approx_end_sec":topics.get(i+1).map(|x|&x["at"]).unwrap_or(&self.snapshot["analyzedUntilMs"]).as_f64().unwrap_or(0.)/1000.})).collect::<Vec<_>>());
            }
        }
        let q = fold(string(&args["query"]));
        let who = fold(string(&args["speaker_id"]));
        let words: Vec<_> = q
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .take(12)
            .collect();
        let center = number("segment_id", 0.);
        if name == "get_context"
            && (!(1.0..=lines.len() as f64).contains(&center) || center.fract() != 0.)
        {
            return json!({"error":"Invalid segment_id"});
        }
        let cap = lines
            .len()
            .saturating_sub(1)
            .min((lines.len() * 3).div_ceil(4));
        let limit = (number("limit", 12.) as usize)
            .clamp(1, 12)
            .min(cap.saturating_sub(self.sent.len()));
        let mut ranked = vec![];
        if sample {
            let n = limit.min(lines.len());
            for k in 0..n {
                if let Some(i) = (k * lines.len() / n..(k + 1) * lines.len() / n)
                    .max_by_key(|&i| string(&lines[i]["text"]).len())
                {
                    ranked.push((0, i))
                }
            }
        } else {
            for (i, l) in lines.iter().enumerate() {
                if l["end_ms"].as_f64().unwrap_or_default() <= start
                    || l["start_ms"].as_f64().unwrap_or_default() >= end
                {
                    continue;
                }
                if name == "get_context"
                    && !(center - number("before", 3.).min(5.)
                        ..=center + number("after", 3.).min(5.))
                        .contains(&((i + 1) as f64))
                {
                    continue;
                }
                if !who.is_empty()
                    && fold(person(&self.data, l)) != who
                    && fold(string(&l["speaker_id"])) != who
                {
                    continue;
                }
                let line = fold(string(&l["text"]));
                let count = words.iter().filter(|w| line.contains(**w)).count();
                if count > 0 || words.is_empty() {
                    ranked.push((words.len() - count, i))
                }
            }
            ranked.sort_unstable()
        }
        let mut result = vec![];
        for &(_, i) in &ranked {
            if result.len() >= limit {
                break;
            }
            if self.sent.iter().any(|r| r["id"] == i + 1) {
                continue;
            }
            let mut row = self.row(i);
            row["text"] = json!(limited(
                string(&row["text"]),
                if sample { 420 } else { 1200 }
            ));
            self.sent
                .push(json!({"id":i+1,"at":row["at"],"end":row["end"]}));
            result.push(row);
        }
        json!({"matched":ranked.len(),"partial":sample||result.len()<ranked.len(),"lines":result})
    }
}
