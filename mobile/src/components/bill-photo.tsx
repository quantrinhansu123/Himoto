import { useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Image, type ImageSource } from "expo-image";
import { X } from "lucide-react-native";
import { useSession } from "@/providers/session";
import { offlineScopeKey } from "@/lib/offline-policy";
import { useTheme } from "@/theme";
import { Button, InlineError } from "./ui";

export function BillPhoto({source,previewSource,label,onReady,context='bill'}:{source:ImageSource;previewSource?:ImageSource;label:string;onReady?:(ready:boolean)=>void;context?:string}) {
  const theme=useTheme(),window=useWindowDimensions(),{api,session}=useSession();
  const [expanded,setExpanded]=useState(false),[zoom,setZoom]=useState(1),[error,setError]=useState(false),[loading,setLoading]=useState(true);
  const [aspect,setAspect]=useState(1);
  const imageWidth=window.width*zoom,imageHeight=imageWidth/aspect;
  const bindSource=(item:ImageSource)=>{
    const uri=typeof item==='object'&&item&&'uri' in item?item.uri:undefined;
    if(!api||!session||!uri||uri.startsWith('file:'))return{source:item,cachePolicy:'none' as const};
    return{source:{...item,cacheKey:JSON.stringify([offlineScopeKey({origin:api.origin,user:session.user}),session.sessionId||session.expiresAt,uri])},cachePolicy:'memory' as const};
  };
  const cardImage=bindSource(previewSource??source),fullImage=bindSource(source);
  return <View style={{gap:12}}>
    {error&&<InlineError message={'Chưa tải được ảnh '+context+'. Tải lại số liệu để kiểm tra đúng ảnh hiện tại.'}/>}
    <Pressable accessibilityRole="button" accessibilityLabel={`Xem lớn ${label}`} onPress={()=>{setZoom(1);setExpanded(true);}}
      style={{borderRadius:16,overflow:"hidden",borderWidth:1,borderColor:theme.border,backgroundColor:theme.surface}}>
      <View style={{width:"100%",height:280,backgroundColor:theme.background,justifyContent:"center",alignItems:"center"}}>
        <Image source={cardImage.source} accessibilityLabel={label} cachePolicy={cardImage.cachePolicy} contentFit="contain" transition={140} style={{width:"100%",height:280,backgroundColor:theme.background}}
          onLoadStart={()=>{setLoading(true);}}
          onLoad={event=>{setLoading(false);setError(false);if(event.source.width>0&&event.source.height>0)setAspect(Math.max(.1,Math.min(10,event.source.width/event.source.height)));onReady?.(true);}}
          onError={()=>{setLoading(false);setError(true);onReady?.(false);}}/>
        {loading&&!error&&(
          <View pointerEvents="none" style={[StyleSheet.absoluteFill,{alignItems:"center",justifyContent:"center",gap:8,backgroundColor:theme.background}]}>
            <ActivityIndicator size="small" color={theme.primary}/>
            <Text style={{color:theme.muted,fontSize:12.5,fontWeight:"600"}}>Đang tải ảnh…</Text>
          </View>
        )}
      </View>
      <Text style={{color:theme.primary,textAlign:"center",padding:14,fontSize:15.5,fontWeight:"700"}}>Xem ảnh lớn</Text>
    </Pressable>
    <Modal visible={expanded} animationType="none" onRequestClose={()=>setExpanded(false)} accessibilityViewIsModal>
      <SafeAreaProvider><SafeAreaView style={{flex:1,backgroundColor:theme.background}}>
        <View style={{padding:12,gap:8,flexShrink:0,zIndex:1,backgroundColor:theme.background}}>
          <View style={{flexDirection:"row",alignItems:"center",gap:12}}>
            <Text accessibilityRole="header" style={{flex:1,color:theme.text,fontSize:20,fontWeight:"800"}}>{label}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={'Đóng ảnh '+context} onPress={()=>setExpanded(false)}
              style={{width:48,height:48,alignItems:"center",justifyContent:"center",borderWidth:1,borderColor:theme.controlBorder,borderRadius:12}}>
              <X size={22} color={theme.text} accessible={false}/>
            </Pressable>
          </View>
          <View style={{flexDirection:"row",gap:12}}>
            <Button equalWidth secondary label="Thu nhỏ" disabled={zoom===1} onPress={()=>setZoom(value=>Math.max(1,value-1))}/>
            <Button equalWidth label="Phóng to" disabled={zoom===3} onPress={()=>setZoom(value=>Math.min(3,value+1))}/>
          </View>
          <Text accessibilityLiveRegion="polite" style={{color:theme.muted,fontSize:15}}>Mức {zoom}× · Kéo để xem chi tiết.</Text>
        </View>
        <View style={{flex:1,minHeight:0,overflow:"hidden"}}><ScrollView horizontal nestedScrollEnabled style={{flex:1}} contentContainerStyle={{width:imageWidth}}>
          <ScrollView nestedScrollEnabled style={{width:imageWidth}} contentContainerStyle={{height:imageHeight}}>
            <Image source={fullImage.source} cachePolicy={fullImage.cachePolicy} contentFit="contain" accessibilityLabel={label}
              style={{width:imageWidth,height:imageHeight}}/>
          </ScrollView>
        </ScrollView></View>
      </SafeAreaView></SafeAreaProvider>
    </Modal>
  </View>;
}
