import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { RoutePanel, type RoutePanelProps } from "./route-panel";
import { useRouteBook } from "./use-route-book";

type Props = Omit<RoutePanelProps, "book" | "onBookChange"> & { workspaceId: string };

/** Self-loading route panel for screens that only know a workspace id. */
export function TaskRouteView({ workspaceId, ...props }: Props) {
  const { book, loading, error, accept } = useRouteBook(workspaceId);
  if (!book) {
    return (
      <View style={[styles.empty, props.embedded ? styles.emptyEmbedded : null]}>
        {loading ? <ActivityIndicator color={props.theme.colors.accent} /> : (
          <Text style={[styles.text, { color: props.theme.colors.statusDanger }]}>{error}</Text>
        )}
      </View>
    );
  }
  return <RoutePanel key={book.taskRootWorkspaceId} {...props} book={book} onBookChange={accept} />;
}

const styles = StyleSheet.create({
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 14 },
  emptyEmbedded: { flex: 0, minHeight: 96 },
  text: { fontSize: 11, lineHeight: 16 },
});
